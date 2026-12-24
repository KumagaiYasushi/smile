import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';
import { createAuthStore, totpCode } from '../lib/auth.ts';
import {createTemplateStore} from '../lib/task-templates.ts';
import {createTaskStore} from '../lib/tasks.ts';

// Synthetic credentials live only in memory and in a temporary database.
// No traces/HAR files are recorded: they could contain passwords or MFA enrollment keys.
const secrets = new Set();
const remember = (value) => { secrets.add(value); return value; };
function sanitized(error) {
  let message = error instanceof Error ? error.message : String(error);
  for (const value of secrets) message = message.replaceAll(value, '[redacted]');
  return new Error(message);
}
const base = 'http://localhost:3200';
const output = resolve('test-results/browser');
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
assert.ok(existsSync('.next/BUILD_ID'), 'Run npm run build before browser checks');
assert.ok(existsSync(executablePath), 'A Chromium executable is required');
mkdirSync(output, { recursive: true });

async function harness(name, viewport, run, javaScriptEnabled = true, environment = {}, linkedTemporary = false, dropboxMock = false) {
  const directory = mkdtempSync(join(tmpdir(), 'smile-browser-'));
  const dataDirectory = join(directory, 'data', 'verification'); mkdirSync(dataDirectory, { recursive: true });
  const osTemporaryAlias = linkedTemporary ? join(directory, 'var') : undefined;
  if (osTemporaryAlias) { const physical = join(directory, 'private-var'); mkdirSync(physical, { mode: 0o700 }); symlinkSync(physical, osTemporaryAlias); }
  const key = remember(randomBytes(32).toString('hex'));
  const password = remember(randomBytes(24).toString('base64url'));
  const artifactDirectory = join(output, name);
  mkdirSync(artifactDirectory, { recursive: true });
  let db, server, browser, page;
  let logs = '';
  const errors = [];
  const stages = [];
  try {
    db = new Database(join(dataDirectory, 'seminars.db'));
    const auth = createAuthStore(db, key);createTaskStore(db);createTemplateStore(db);
    await auth.createUser('member@example.invalid', password, 'member');
    await auth.createUser('admin@example.invalid', password, 'admin');
    server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3200'], {
      cwd: process.cwd(), env: { ...process.env, SMILE_DATA_DIR: dataDirectory, AUTH_MFA_KEY: key, APP_ORIGIN: base, SMILE_REVIEW_BACKUP_ROOT: directory + '-backups', ...environment, ...(osTemporaryAlias ? { TMPDIR: osTemporaryAlias } : {}), ...(dropboxMock ? { SMILE_BROWSER_FIXTURE_DIR: directory, NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + pathToFileURL(resolve('tests/helpers/dropbox-http-mock.mjs')).href].filter(Boolean).join(' ') } : {}) }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (chunk) => { logs = (logs + chunk).slice(-4000); });
    server.stderr.on('data', (chunk) => { logs = (logs + chunk).slice(-4000); });
    for (let attempt = 0; attempt < 100 && !logs.includes('Ready in'); attempt++) {
      if (server.exitCode !== null) throw new Error('Isolated browser test server failed to start');
      await delay(100);
    }
    assert.ok(logs.includes('Ready in'), 'isolated server readiness');
    browser = await chromium.launch({ executablePath, headless: true });
    const context = await browser.newContext({ viewport, javaScriptEnabled, isMobile: viewport.width < 600, hasTouch: viewport.width < 600, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    await context.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    context.on('page', (opened) => opened.on('pageerror', (error) => errors.push(error.message)));
    page = await context.newPage();
    page.setDefaultTimeout(7000);
    async function screenshot(label, target = page) {
      if (new URL(target.url()).pathname.startsWith('/login')) return;
      await target.screenshot({ path: join(artifactDirectory, `${label}.png`), fullPage: true });
    }
    async function layout(label, target = page) {
      const size = await target.evaluate(() => ({ width: innerWidth, content: document.documentElement.scrollWidth }));
      assert.ok(size.content <= size.width + 1, `${label}: page horizontally overflows (${size.content} > ${size.width})`);
    }
    async function step(label, action) {
      await action(); stages.push(label); console.log(`PASS ${name}: ${label}`);
    }
    await run({ page, context, db, password, step, screenshot, layout, directory: dataDirectory, runtimeKey: key, osTemporaryAlias });
    assert.deepEqual(errors, [], 'uncaught browser errors');
    rmSync(join(artifactDirectory, 'failure.png'), { force: true });
    writeFileSync(join(artifactDirectory, 'result.json'), JSON.stringify({ scenario: name, viewport, stages, browser_errors: errors }, null, 2));
  } catch (error) {
    if (page && !page.isClosed() && page.url().startsWith(base) && !new URL(page.url()).pathname.startsWith('/login')) {
      await page.screenshot({ path: join(artifactDirectory, 'failure.png'), fullPage: true }).catch(() => {});
    }
    writeFileSync(join(artifactDirectory, 'result.json'), JSON.stringify({ scenario: name, viewport, stages, failure: sanitized(error).message }, null, 2));
    throw sanitized(error);
  } finally {
    await browser?.close();
    if (server && server.exitCode === null) { const stopped = once(server, 'exit'); server.kill('SIGTERM'); await stopped; }
    db?.close();
    rmSync(directory, { recursive: true, force: true });
    rmSync(directory + '-backups', { recursive: true, force: true });
  }
}

async function login(page, password, email = 'member@example.invalid') {
  await page.goto(`${base}/`);
  await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible();
  await page.getByLabel('メールアドレス', { exact: true }).fill(email);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
}

async function memberFlow({ page, context, db, password, step, screenshot, layout }) {
  async function openSystemMenu(){const button=page.getByRole('button',{name:'システムメニューを開く',exact:true});if(await button.isVisible())await button.click();}
  async function selectExternalSpeaker(){
    const section=page.locator('[data-form-section="演者・テーマ"]');await section.evaluate(node=>{node.open=true;});
    const dateAdd=section.getByRole('button',{name:/^\d{4}-\d{2}-\d{2}に演者を追加$/});if(await dateAdd.count())await dateAdd.first().click();else await section.getByRole('button',{name:'演者を追加',exact:true}).click();
    const speaker=section.getByRole('group',{name:'演者 1',exact:true});
    await speaker.getByLabel('演者区分').selectOption('EXTERNAL_LECTURER');
    await speaker.getByLabel('名簿から選択').selectOption({label:'UI検証の外部講師 / UI検証の編集済み施設'});
  }
  async function expandEventForm(){await page.waitForFunction(()=>{const form=document.querySelector('form[data-stable-editor]');return form&&Object.keys(form).some(key=>key.startsWith('__reactProps$'));});await page.locator('details[data-form-section],details[data-speaker-editor]').evaluateAll(sections=>sections.forEach(section=>{section.open=true;}));}
  async function showParticipantDetails(name){
    const dialog=page.getByRole('dialog',{name:'参加者の詳細',exact:true});if(await dialog.isVisible()){if(!name||await dialog.getByText(name,{exact:true}).count())return dialog;await dialog.getByRole('button',{name:'詳細を閉じる',exact:true}).click();await expect(dialog).toHaveCount(0);}
    const records=page.viewportSize().width<1280?page.locator('[aria-label="参加者カード一覧"] article'):page.getByRole('table',{name:'参加者名簿一覧',exact:true}).locator('tbody tr');
    const record=name?records.filter({hasText:name}):records.first();
    await record.getByRole('button',{name:'詳細',exact:true}).click();await expect(dialog).toBeVisible();return dialog;
  }
  const eventName = 'UI検証用の架空セミナー';
  const method = ({ 1280: 'ONSITE', 390: 'ONLINE', 320: 'HYBRID' })[page.viewportSize().width];
  const methodLabels = { ONSITE: '現地開催', ONLINE: 'オンライン', HYBRID: '現地開催＋オンライン' };
  let eventId, venueId;
  async function expectReceptionCounts(values) {
    const summary = page.getByRole('region', { name: '受付状態別の人数', exact: true });
    for (const [index,label] of ['受付確認待ち','受付確定','キャンセル','未設定'].entries()) {
      await expect(summary.getByText(label, { exact: true }).locator('..').locator('dd')).toHaveText(`${values[index]}名`);
    }
    await expect(summary.getByText('キャンセル待ち', { exact: true }).locator('..').locator('dd')).toHaveText(`${values[4] ?? 0}名`);
    await expect(summary.getByText(`名簿登録：${values.reduce((sum,count)=>sum+count,0)}名`, { exact: true })).toBeVisible();
  }
  async function expectReceptionAppearance(row, status) {
    await expect(row).toHaveAttribute('data-reception', status ?? 'unset');
    await expect(row.getByRole('button', { name: '受付状態を変更', exact: true })).toBeEnabled();
    const appearance = await row.evaluate(node => {
      const badge = node.querySelector('[data-reception-badge]');
      const style = getComputedStyle(badge), surface = getComputedStyle(node);
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      const rgb = color => { ctx.clearRect(0,0,1,1); ctx.fillStyle = color; ctx.fillRect(0,0,1,1); return [...ctx.getImageData(0,0,1,1).data].slice(0,3); };
      const luminance = channels => channels.map(value => { const v=value/255; return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4; }).reduce((sum,value,index)=>sum+value*[0.2126,0.7152,0.0722][index],0);
      const foreground=luminance(rgb(style.color)), background=luminance(rgb(style.backgroundColor));
      const detail=node.querySelector('h3') ?? node.querySelector('td:first-child > div');
      const detailColor=luminance(rgb(getComputedStyle(detail).color)), rowBackground=luminance(rgb(surface.backgroundColor));
      return { badge: rgb(style.backgroundColor).join(','), surface: surface.backgroundColor, opacity: surface.opacity, pointerEvents: surface.pointerEvents, contrast: (Math.max(foreground,background)+0.05)/(Math.min(foreground,background)+0.05), detailContrast: (Math.max(detailColor,rowBackground)+0.05)/(Math.min(detailColor,rowBackground)+0.05) };
    });
    assert.equal(appearance.opacity,'1','cancelled records retain readable text without whole-row opacity');
    assert.notEqual(appearance.pointerEvents,'none');
    assert.ok(appearance.contrast>=4.5,`reception badge text contrast ${appearance.contrast}`);
    if (status === 'cancelled') assert.ok(appearance.detailContrast>=4.5,`cancelled detail text contrast ${appearance.detailContrast}`);
    return appearance;
  }
  await step('ログインと未認証の保護', async () => {
    await login(page, password);
    await expect(page.getByRole('heading', { name: 'イベント一覧', exact: true })).toBeVisible();
    assert.equal((await page.request.get(`${base}/api/admin/users`)).status(), 403);
    const cookie = (await context.cookies()).find((item) => item.name === 'smile_session');
    assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Strict');
    await layout('イベント一覧');
  });
  await step('登録画面の折りたたみ・閉じた欄のエラー表示',async()=>{
    await page.goto(`${base}/seminars/new`);
    const sections=page.locator('details[data-form-section]');await expect(sections).toHaveCount(10);
    await expect(page.locator('details[data-form-section][open]')).toHaveCount(1);
    const compact=await page.evaluate(()=>document.documentElement.scrollHeight);
    await layout('折りたたみ式イベント登録');await screenshot('compact-registration');
    const initialLocation=page.url(),historyLength=await page.evaluate(()=>history.length);
    const jumpMenu=page.getByRole('navigation',{name:'入力項目へ移動',exact:true});
    await jumpMenu.getByRole('link',{name:'参加費',exact:true}).click();
    const fees=page.locator('details[data-form-section="参加費"]');await expect(fees).toHaveAttribute('open','');
    const summary=fees.locator(':scope > summary');await expect(summary).toBeFocused();
    assert.ok((await summary.boundingBox()).y>=0);
    await fees.getByLabel('歯科衛生士（円）',{exact:true}).fill('1234');
    await jumpMenu.getByRole('link',{name:'基本情報',exact:true}).click();
    await page.getByRole('link',{name:'保存操作へ移動 ↓',exact:true}).click();
    await expect(page.locator('[data-save-actions]')).toBeFocused();
    assert.equal(await page.evaluate(()=>history.length),historyLength,'section navigation does not add browser history');assert.equal(page.url(),initialLocation);
    assert.equal(db.prepare('SELECT count(*) n FROM seminars').get().n,0,'section navigation never saves an event');
    await jumpMenu.getByRole('link',{name:'参加費',exact:true}).click();
    await expect(fees.getByLabel('歯科衛生士（円）',{exact:true})).toHaveValue('1234');await fees.getByLabel('歯科衛生士（円）',{exact:true}).fill('');
    await summary.click();

    await expandEventForm();const expanded=await page.evaluate(()=>document.documentElement.scrollHeight);assert.ok(expanded>compact*2);
    for(const section of await page.locator('details[data-form-section]').all())if(await section.evaluate(el=>el.open))await section.locator(':scope > summary').click();await expect(page.locator('details[data-form-section][open]')).toHaveCount(0);
    await page.locator('[data-form-section="演者・テーマ"] > summary').click();
    await page.getByRole('button',{name:'演者を追加',exact:true}).click();
    await page.getByRole('group',{name:'演者 1',exact:true}).getByLabel('演者区分').selectOption('EXTERNAL_LECTURER');
    await page.locator('[data-form-section="基本情報"] > summary').click();
    await page.getByLabel('セミナー名',{exact:false}).fill('折りたたみの入力確認');await page.getByLabel('開催回数',{exact:false}).selectOption('SINGLE');
    for(const section of await page.locator('details[data-form-section]').all())if(await section.evaluate(el=>el.open))await section.locator(':scope > summary').click();
    await page.getByRole('button',{name:'登録する',exact:true}).click();
    const external=page.locator('[data-form-section="演者・テーマ"]').getByLabel('氏名',{exact:true});await expect(external).toBeVisible();await expect(external).toHaveAttribute('aria-invalid','true');
    const actions=page.locator('[aria-label="イベントの保存操作"]');assert.equal(await actions.evaluate(el=>getComputedStyle(el).position),'static');
    page.once('dialog',dialog=>dialog.dismiss());await actions.getByRole('button',{name:'キャンセル',exact:true}).click();
    assert.ok(page.url().endsWith('/seminars/new'));await expect(page.getByLabel('セミナー名',{exact:false})).toHaveValue('折りたたみの入力確認');
    page.once('dialog',dialog=>dialog.accept());await actions.getByRole('button',{name:'キャンセル',exact:true}).click();
    await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM seminars').get().n,0);
    await page.goto(base);
  });
  await step('会場台帳の登録・検索・保存失敗時の入力保持', async () => {
    await openSystemMenu();await page.getByRole('link', { name: '会場台帳', exact: true }).click();
    await page.getByRole('button', { name: '＋ 会場を登録', exact: true }).click();
    const editor = page.getByRole('form', { name: '会場の編集', exact: true });
    await editor.getByLabel('会場名（必須）', { exact: true }).fill('UI検証の架空会場');
    await editor.getByLabel('部屋名', { exact: true }).fill('第1会議室');
    await editor.getByLabel('住所', { exact: true }).fill('UI検証の架空住所');
    await editor.getByLabel('窓口担当者', { exact: true }).fill('UI検証の架空窓口');
    await editor.getByLabel('メールアドレス', { exact: true }).fill('venue@example.invalid');
    await editor.getByLabel('定員（人）', { exact: true }).fill('50');
    await editor.getByLabel('参考料金（円）', { exact: true }).fill('10000');
    await editor.getByLabel('料金の単位・条件', { exact: true }).fill('半日');
    await editor.getByLabel('設備・備品', { exact: true }).fill('プロジェクター');
    await editor.getByLabel('予約方法・キャンセル条件', { exact: true }).fill('UI検証用の架空条件');
    await page.route(`${base}/api/venues`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の会場保存エラー' }) }), { times: 1 });
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(editor.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('検証用の会場保存エラー');
    await expect(editor.getByLabel('住所', { exact: true })).toHaveValue('UI検証の架空住所');
    assert.equal(db.prepare('SELECT count(*) n FROM venues').get().n, 0);
    await layout('会場の編集');
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('保存しました');
    venueId = db.prepare('SELECT id FROM venues').get().id;
    await page.getByLabel('会場を検索', { exact: true }).fill('存在しない検索語');
    await page.getByRole('button', { name: '検索', exact: true }).click();
    await expect(page.getByRole('article')).toHaveCount(0);
    await page.getByLabel('会場を検索', { exact: true }).fill('架空住所');
    await page.getByRole('button', { name: '検索', exact: true }).click();
    await expect(page.getByRole('article')).toHaveCount(1);
    await page.getByLabel('会場を検索', { exact: true }).fill('');
    await page.getByRole('button', { name: '検索', exact: true }).click();
    await expect(page.getByRole('article')).toHaveCount(1);
    await layout('会場台帳'); await screenshot('venues');
  });
  await step('ダッシュボードの研究会カレンダー表示切替',async()=>{
    for(const path of ['/dashboard']){
      await page.goto(`${base}${path}`);
      const calendar=page.getByRole('region',{name:'歯周基本治療研究会カレンダー',exact:true});
      await expect(calendar).toBeVisible();
      const frame=calendar.locator('iframe');
      let src=new URL(await frame.getAttribute('src'));assert.equal(src.searchParams.get('src'),'ll3g7e3vbkom98qssfokalpl58@group.calendar.google.com');assert.equal(src.searchParams.get('ctz'),'Asia/Tokyo');assert.equal(src.searchParams.get('mode'),'MONTH');
      await calendar.getByRole('button',{name:'予定一覧',exact:true}).click();
      src=new URL(await frame.getAttribute('src'));assert.equal(src.searchParams.get('mode'),'AGENDA');
      await expect(calendar.getByRole('button',{name:'予定一覧',exact:true})).toHaveAttribute('aria-pressed','true');
      await calendar.getByRole('button',{name:'カレンダーを再表示',exact:true}).click();
      await calendar.getByRole('button',{name:'月表示',exact:true}).click();
      await expect(calendar.getByRole('link',{name:'iCal形式を開く',exact:true})).toHaveAttribute('href','https://calendar.google.com/calendar/ical/ll3g7e3vbkom98qssfokalpl58%40group.calendar.google.com/public/basic.ics');
      await layout('研究会カレンダー');
    }
  });
  await step('外部講師リストの初期値・追加・編集',async()=>{
    await openSystemMenu();await page.getByRole('link',{name:'外部講師リスト',exact:true}).click();
    for(const [name,facility] of [['長谷剛志','能登総合病院'],['橋本二郎','東京大学生物学講座']]){
      const card=page.getByRole('article').filter({has:page.getByRole('heading',{name,exact:true})});
      await expect(card).toContainText(facility);
    }
    await page.getByRole('button',{name:'＋ 名簿に追加',exact:true}).click();
    const editor=page.getByRole('form',{name:'外部講師の編集',exact:true});
    await editor.getByLabel('氏名',{exact:true}).fill('UI検証の外部講師');
    await editor.getByLabel('勤務施設名',{exact:true}).fill('UI検証の勤務施設');
    await editor.getByRole('button',{name:'保存する',exact:true}).click();await expect(editor).toBeHidden();
    const card=page.getByRole('article').filter({hasText:'UI検証の外部講師'});
    await card.getByRole('button',{name:'編集',exact:true}).click();
    await editor.getByLabel('勤務施設名',{exact:true}).fill('UI検証の編集済み施設');
    await editor.getByRole('button',{name:'保存する',exact:true}).click();await expect(editor).toBeHidden();
    await expect(card).toContainText('UI検証の編集済み施設');await layout('外部講師リスト');
  });
  await step('研究会名簿への登録と選択候補', async () => {
    await openSystemMenu();await page.getByRole('link',{name:'講師・サポート名簿',exact:true}).click();
    await expect(page.getByRole('heading',{name:'研究会講師・サポート名簿',exact:true})).toBeVisible();
    for(const [name,role] of [['UI検証の架空講師','SOCIETY_LECTURER'],['UI検証の架空サポート','SOCIETY_SUPPORT'],['UI検証の追加サポート','SOCIETY_SUPPORT'],['競合時に保持する氏名','SOCIETY_SUPPORT']]) {
      await page.getByRole('button',{name:'＋ 名簿に追加',exact:true}).click();
      const editor=page.getByRole('form',{name:'研究会名簿の編集',exact:true});
      await editor.getByLabel('氏名',{exact:true}).fill(name);
      await editor.getByLabel('区分',{exact:true}).selectOption(role);
      await editor.getByRole('button',{name:'保存する',exact:true}).click();
      await expect(editor).toBeHidden();
      await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
    }
    await layout('研究会名簿');
  });
  await step('10種類の役割へ講師・サポートの複数登録と兼任・変更・競合',async()=>{
    await page.goto(`${base}/seminars/new`);await expandEventForm();
    await page.getByLabel('セミナー名',{exact:false}).fill('UI検証・準備と当日の役割');await page.getByLabel('開催回数',{exact:false}).selectOption('SINGLE');
    const roleNames=['会場担当','外部講師担当','昼食担当','会計担当','告知WEB担当','協賛担当','受付','総合司会','座長','懇親会'];
    async function roleGroup(label){const group=page.locator(`fieldset[aria-label="${label}の担当者（複数選択可）"]`);await group.locator('..').evaluate(node=>{node.open=true;});return group;}
    for(const role of roleNames){const group=await roleGroup(role);for(const name of ['UI検証の架空講師','UI検証の架空サポート'])await group.getByRole('checkbox',{name:`${name}を担当者に選択`,exact:true}).check();}
    await page.route(`${base}/api/seminars`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'検証用の役割保存エラー'})}),{times:1});
    await page.getByRole('button',{name:'登録する',exact:true}).click();await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('検証用の役割保存エラー');
    await expect((await roleGroup('会場担当')).getByRole('checkbox',{name:'UI検証の架空講師を担当者に選択',exact:true})).toBeChecked();
    await page.getByRole('button',{name:'登録する',exact:true}).click();await expect(page.getByRole('heading',{name:'UI検証・準備と当日の役割',exact:true})).toBeVisible();const sid=Number(new URL(page.url()).pathname.split('/')[2]);
    const row=db.prepare('SELECT assignments_json FROM event_role_assignments WHERE seminar_id=?').get(sid);assert.ok(row);for(const people of Object.values(JSON.parse(row.assignments_json)))assert.equal(people.length,2);
    await page.getByRole('link',{name:'役割担当',exact:true}).click();await expect(page.getByRole('heading',{name:'役割担当',exact:true})).toBeVisible();
    const reception=await roleGroup('受付');await reception.getByRole('checkbox',{name:'UI検証の架空講師を担当者に選択',exact:true}).uncheck();
    const chair=await roleGroup('座長');await chair.getByRole('checkbox',{name:'UI検証の架空サポートを担当者に選択',exact:true}).uncheck();
    await page.getByRole('button',{name:'役割担当を保存',exact:true}).click();await expect(page.getByRole('status')).toContainText('保存しました');
    await page.reload();await expect((await roleGroup('受付')).getByRole('checkbox',{name:'UI検証の架空講師を担当者に選択',exact:true})).not.toBeChecked();await expect((await roleGroup('座長')).getByRole('checkbox',{name:'UI検証の架空講師を担当者に選択',exact:true})).toBeChecked();
    const mc=await roleGroup('総合司会');await mc.getByRole('checkbox',{name:'UI検証の架空サポートを担当者に選択',exact:true}).uncheck();
    const data=await (await page.request.get(`${base}/api/seminars/${sid}/roles`)).json();const assignments=Object.fromEntries(Object.entries(data.assignments).map(([key,people])=>[key,people.map(({member_id,member_version})=>({member_id,member_version}))]));assignments.WEB=[];
    assert.equal((await page.request.put(`${base}/api/seminars/${sid}/roles`,{headers:{Origin:base},data:{version:data.version,assignments}})).status(),200);
    await page.getByRole('button',{name:'役割担当を保存',exact:true}).click();await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('別の操作');await expect(mc.getByRole('checkbox',{name:'UI検証の架空サポートを担当者に選択',exact:true})).not.toBeChecked();
    page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'担当・名簿を再取得',exact:true}).click();await expect(mc.getByRole('checkbox',{name:'UI検証の架空サポートを担当者に選択',exact:true})).toBeChecked();
    await layout('イベントの役割担当');await screenshot('event-roles');
    await page.goto(`${base}/seminars/${sid}/edit`);await expandEventForm();const lunch=await roleGroup('昼食担当');await lunch.getByRole('checkbox',{name:'UI検証の架空サポートを担当者に選択',exact:true}).uncheck();await page.getByRole('button',{name:'変更を保存',exact:true}).click();await expect(page.getByRole('heading',{name:'UI検証・準備と当日の役割',exact:true})).toBeVisible();
    const saved=JSON.parse(db.prepare('SELECT assignments_json FROM event_role_assignments WHERE seminar_id=?').get(sid).assignments_json);assert.equal(saved.LUNCH.length,1);assert.equal(saved.CHAIR.length,1);assert.equal(saved.MC.length,2);
    await page.getByRole('button',{name:'削除',exact:true}).click({trial:true});page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'削除',exact:true}).click();await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();assert.equal(db.prepare('SELECT count(*) n FROM event_role_assignments WHERE seminar_id=?').get(sid).n,0);assert.equal(db.prepare('SELECT count(*) n FROM event_role_history WHERE seminar_id=?').get(sid).n,0);
  });
  async function onlyLunchTarget(editor,target) {
    for(const label of ['講師','外部講師','サポートメンバー','参加者','その他'])await editor.getByRole('checkbox',{name:label,exact:true}).setChecked(label===target);
  }
  await step('打ち合わせの同時登録・登録後の変更・外部講師金額・HOME',async()=>{
    await page.goto(`${base}/seminars/new`);await expandEventForm();
    await page.getByLabel('イベント種別',{exact:true}).selectOption('OTHER');
    await page.getByLabel('セミナー名',{exact:false}).fill('UI検証・打ち合わせ付きその他');
    await page.getByLabel('開催回数',{exact:false}).selectOption('SINGLE');
    await page.getByLabel('開催日 1',{exact:true}).fill('2027-12-01');
    await page.getByLabel('2027-12-01の開催方法',{exact:true}).selectOption('HYBRID');
    await expect(page.getByRole('heading',{name:'演者登録（複数名登録可）',exact:true})).toBeVisible();
    await expect(page.getByRole('heading',{name:'講師・スタッフ',exact:true})).toHaveCount(0);
    await selectExternalSpeaker();
    await page.getByLabel('お車代（円）',{exact:true}).fill('5000');await page.getByLabel('謝礼（円）',{exact:true}).fill('50000');
    const daily=page.getByRole('region',{name:'研究会名簿から出欠登録',exact:true});
    await daily.getByRole('group',{name:'UI検証の架空講師の出欠',exact:true}).getByRole('radio',{name:'欠席',exact:true}).click();
    const region=page.getByRole('region',{name:'打ち合わせの設定',exact:true});
    for(const [index,method]of ['ONSITE','ONLINE','OTHER'].entries()){
      await region.getByRole('button',{name:'＋ 打ち合わせを追加',exact:true}).click();
      const plan=region.getByRole('group',{name:`打ち合わせ ${index+1}`,exact:true});
      await plan.getByLabel('打ち合わせ日',{exact:true}).fill(['2027-11-01','2027-11-08','2027-11-15'][index]);
      await plan.getByLabel('打ち合わせの開催方法',{exact:true}).selectOption(method);
      await plan.getByRole('group',{name:'UI検証の架空講師の打ち合わせ出欠',exact:true}).getByRole('radio',{name:index===1?'欠席':'出席',exact:true}).click();
    }
    const first=region.getByRole('group',{name:'打ち合わせ 1',exact:true});
    await first.getByLabel('開始時刻（任意・日本時間）',{exact:true}).selectOption('10:00');
    await first.getByRole('group',{name:'UI検証の架空講師の打ち合わせ出欠',exact:true}).getByRole('radio',{name:'出席',exact:true}).click();
    await first.getByRole('group',{name:'UI検証の架空サポートの打ち合わせ出欠',exact:true}).getByRole('radio',{name:'出席',exact:true}).click();
    await layout('打ち合わせ登録画面');
    await page.route(`${base}/api/seminars`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'検証用の打ち合わせ同時保存エラー'})}),{times:1});
    await page.getByRole('button',{name:'登録する',exact:true}).click();
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('検証用の打ち合わせ同時保存エラー');
    await expect(first.getByLabel('打ち合わせ日',{exact:true})).toHaveValue('2027-11-01');
    await page.getByRole('button',{name:'登録する',exact:true}).click();
    await expect(page.getByRole('heading',{name:'UI検証・打ち合わせ付きその他',exact:true})).toBeVisible();
    const sid=Number(new URL(page.url()).pathname.split('/')[2]);
    assert.equal(db.prepare('SELECT count(*) n FROM event_meetings WHERE seminar_id=?').get(sid).n,3);
    const payment=JSON.parse(db.prepare('SELECT external_payment FROM seminars WHERE id=?').get(sid).external_payment);assert.deepEqual(payment,{travel:5000,honorarium:50000});
    assert.equal(JSON.parse(db.prepare('SELECT responses_json FROM event_staff WHERE seminar_id=?').get(sid).responses_json)['2027-12-01'],'ABSENT');
    assert.equal(db.prepare('SELECT count(*) n FROM event_tasks WHERE seminar_id=?').get(sid).n,0);
    await expect(page.getByRole('link',{name:'タスク・期限管理',exact:true})).toHaveCount(0);
    await expect(page.getByRole('navigation',{name:'イベントメニュー',exact:true})).toBeVisible();
    if(page.viewportSize().width>=1024)await expect(page.getByRole('navigation',{name:'システムメニュー',exact:true})).toBeVisible();else await expect(page.getByRole('navigation',{name:'システムメニュー',exact:true})).toBeHidden();
    await layout('タスクを含まないイベントメニュー');await screenshot('event-menu');

    await openSystemMenu();await page.getByRole('link',{name:'HOME',exact:true}).click();
    const rows=page.locator('a[data-entry-kind]');
    await expect(rows).toHaveCount(4);await expect(rows.first()).toContainText('2027/11/01');
    await page.getByLabel('イベント種別で絞り込み',{exact:true}).selectOption('OTHER');await expect(rows).toHaveCount(4);
    await page.getByLabel('予定の種類',{exact:true}).selectOption('MEETING');await expect(rows).toHaveCount(3);
    await layout('HOMEのイベント一覧');await screenshot('home');await rows.first().click();
    await expect(page.getByRole('heading',{name:'打ち合わせ',exact:true})).toBeVisible();
    await expect(first.getByLabel('打ち合わせ日',{exact:true})).toHaveValue('2027-11-01');
    await first.getByLabel('打ち合わせ日',{exact:true}).fill('2027-11-02');
    const lecturer=first.getByRole('group',{name:'UI検証の架空講師の打ち合わせ出欠',exact:true});
    await expect(lecturer.getByRole('radio',{checked:true})).toHaveCount(0);
    await expect(lecturer.getByRole('radio')).toHaveCount(2);
    await lecturer.getByRole('radio',{name:'出席',exact:true}).click();
    await first.getByLabel('打ち合わせの開催方法',{exact:true}).selectOption('ONLINE');
    page.once('dialog',dialog=>dialog.accept());await region.getByRole('group',{name:'打ち合わせ 3',exact:true}).getByRole('button',{name:'この打ち合わせを削除',exact:true}).click();
    await page.getByRole('button',{name:'打ち合わせを保存',exact:true}).click();
    await expect(page.getByRole('status')).toContainText('打ち合わせを保存しました');assert.equal(db.prepare('SELECT count(*) n FROM event_meetings WHERE seminar_id=?').get(sid).n,2);
    await page.reload();await expect(lecturer.getByRole('radio',{name:'出席',exact:true})).toBeChecked();
    await page.goto(`${base}/seminars/${sid}/edit`);await expandEventForm();await expect(page.getByLabel('謝礼（円）',{exact:true})).toHaveValue('50000');await expect(first.getByLabel('打ち合わせ日',{exact:true})).toHaveValue('2027-11-02');
    await page.goto(`${base}/seminars/${sid}`);page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'削除',exact:true}).click();await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM event_meetings').get().n,0);
  });
  await step('懇親会ごとの名簿出欠・その他複数名・入力エラーの赤表示',async()=>{
    await page.goto(`${base}/seminars/new`);await expandEventForm();
    const name=page.getByLabel('セミナー名',{exact:false});
    await name.fill('   ');await page.getByLabel('開催回数',{exact:false}).selectOption('SINGLE');
    await page.getByRole('button',{name:'登録する',exact:true}).click();
    await expect(name).toHaveAttribute('aria-invalid','true');await expect(name).toHaveCSS('border-top-color','rgb(220, 38, 38)');
    await name.fill('UI検証・懇親会の出欠');await expect(name).not.toHaveAttribute('aria-invalid','true');
    await selectExternalSpeaker();
    await page.getByLabel('懇親会の開催',{exact:true}).selectOption('HELD');
    const first=page.getByRole('group',{name:'開催日の懇親会 1',exact:true});
    assert.ok(await first.evaluate(el=>{const attendance=el.querySelector('[aria-label="懇親会の出欠登録"]'),venue=el.querySelector('[aria-label="懇親会の場所・住所"]');return !!(attendance.compareDocumentPosition(venue)&Node.DOCUMENT_POSITION_FOLLOWING);}), '出欠登録の後にお店情報を表示');

    await first.getByLabel('懇親会の開催日',{exact:true}).fill('2027-11-03');await first.getByLabel('懇親会の開始時刻',{exact:true}).selectOption('18:00');
    const teacher=first.getByRole('group',{name:'UI検証の架空講師の懇親会出欠',exact:true});
    const support=first.getByRole('group',{name:'UI検証の架空サポートの懇親会出欠',exact:true});
    const guest=first.getByRole('group',{name:'UI検証の外部講師の懇親会出欠',exact:true});
    await expect(teacher.getByRole('radio')).toHaveCount(2);await expect(teacher.getByRole('radio',{checked:true})).toHaveCount(0);
    await teacher.getByRole('radio',{name:'出席',exact:true}).click();await expect(teacher.locator('..')).toHaveClass(/text-green-700/);
    await support.getByRole('radio',{name:'欠席',exact:true}).click();await expect(support.locator('..')).toHaveClass(/text-slate-500/);
    await guest.getByRole('radio',{name:'出席',exact:true}).click();
    await first.getByRole('button',{name:'＋ その他の参加者を追加',exact:true}).click();
    await page.getByRole('button',{name:'登録する',exact:true}).click();
    const other=first.getByLabel('その他の参加者 1の氏名',{exact:true});await expect(other).toHaveAttribute('aria-invalid','true');await expect(other).toHaveCSS('border-top-color','rgb(220, 38, 38)');
    await other.fill('UI検証の同伴者1');await expect(other).not.toHaveAttribute('aria-invalid','true');
    await first.getByRole('group',{name:'その他の参加者 1の懇親会出欠',exact:true}).getByRole('radio',{name:'出席',exact:true}).click();
    await first.getByRole('button',{name:'＋ その他の参加者を追加',exact:true}).click();await first.getByLabel('その他の参加者 2の氏名',{exact:true}).fill('UI検証の同伴者2');
    await first.getByRole('group',{name:'その他の参加者 2の懇親会出欠',exact:true}).getByRole('radio',{name:'欠席',exact:true}).click();
    await page.getByRole('button',{name:'＋ 開催日の懇親会を追加',exact:true}).click();
    const second=page.getByRole('group',{name:'開催日の懇親会 2',exact:true});
    const secondTeacher=second.getByRole('group',{name:'UI検証の架空講師の懇親会出欠',exact:true});
    await expect(secondTeacher.getByRole('radio',{checked:true})).toHaveCount(0);await secondTeacher.getByRole('radio',{name:'欠席',exact:true}).click();
    await layout('懇親会の出欠登録');await screenshot('social-attendance');
    await page.route(`${base}/api/seminars`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'検証用の出欠保存エラー'})}),{times:1});
    await page.getByRole('button',{name:'登録する',exact:true}).click();await expect(teacher.getByRole('radio',{name:'出席',exact:true})).toBeChecked();await expect(other).toHaveValue('UI検証の同伴者1');
    await page.getByRole('button',{name:'登録する',exact:true}).click();await expect(page.getByRole('heading',{name:'UI検証・懇親会の出欠',exact:true})).toBeVisible();
    const sid=Number(new URL(page.url()).pathname.split('/')[2]);
    const saved=JSON.parse(db.prepare('SELECT social_gathering FROM seminars WHERE id=?').get(sid).social_gathering);assert.equal(saved.gatherings[0].attendees.filter(p=>p.role==='OTHER').length,2);assert.equal(saved.gatherings[0].participants,null);
    await page.goto(`${base}/seminars/${sid}/edit`);await expandEventForm();await expect(teacher.getByRole('radio',{name:'出席',exact:true})).toBeChecked();await expect(secondTeacher.getByRole('radio',{name:'欠席',exact:true})).toBeChecked();await expect(other).toHaveValue('UI検証の同伴者1');
    await first.getByLabel('懇親会の開催日',{exact:true}).fill('2027-11-04');await first.getByLabel('懇親会の開始時刻',{exact:true}).selectOption('18:00');await expect(teacher.getByRole('radio',{checked:true})).toHaveCount(0);await expect(secondTeacher.getByRole('radio',{name:'欠席',exact:true})).toBeChecked();
    await guest.getByRole('radio',{name:'欠席',exact:true}).click();await page.getByRole('button',{name:'変更を保存',exact:true}).click();await expect(page.getByRole('heading',{name:'UI検証・懇親会の出欠',exact:true})).toBeVisible();
    await page.goto(`${base}/seminars/${sid}/edit`);await expandEventForm();await expect(guest.getByRole('radio',{name:'欠席',exact:true})).toBeChecked();
    await page.goto(`${base}/seminars/${sid}`);page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'削除',exact:true}).click();await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  });
  await step('登録画面の出欠・昼食の同時保存と登録後の追加変更',async()=>{
    await page.goto(`${base}/seminars/new`);await expandEventForm();
    const fields=await page.locator('details[data-form-section="基本情報"]').locator('select,input[type="text"]').evaluateAll(elements=>elements.slice(0,3).map(e=>e.closest('label')?.textContent??document.querySelector(`label[for="${e.id}"]`)?.textContent??''));
    assert.ok(fields[0].includes('イベント種別')&&fields[1].includes('セミナー名')&&fields[2].includes('開催回数'));
    await page.getByLabel('セミナー名',{exact:false}).fill('UI検証・登録時の出欠と昼食');
    await selectExternalSpeaker();
    await page.getByLabel('開催回数',{exact:false}).selectOption('SINGLE');
    await page.getByLabel('開催日 1',{exact:true}).fill('2027-10-01');
    await page.getByLabel('2027-10-01の開催方法',{exact:true}).selectOption('ONSITE');
    await expect(page.getByLabel('歯科医師・再受講1回（円）',{exact:true})).toHaveCount(0);
    const board=page.getByRole('region',{name:'研究会名簿から出欠登録',exact:true});
    const lecturer=board.getByRole('group',{name:'UI検証の架空講師の出欠',exact:true});
    const support=board.getByRole('group',{name:'UI検証の架空サポートの出欠',exact:true});
    await lecturer.getByRole('radio',{name:'午前のみ',exact:true}).click();
    await expect(lecturer.locator('..')).toHaveClass(/text-green-700/);
    await support.getByRole('radio',{name:'午後のみ',exact:true}).click();
    await expect(support.locator('..')).toHaveClass(/text-green-700/);
    await board.getByRole('group',{name:'UI検証の追加サポートの出欠',exact:true}).getByRole('radio',{name:'欠席',exact:true}).click();
    const food=page.getByRole('region',{name:'登録画面の昼食手配',exact:true});
    await food.getByRole('button',{name:'＋ 昼食手配を追加',exact:true}).click();
    const first=food.getByRole('group',{name:'昼食手配 1',exact:true});
    await expect(first.getByLabel('講師のオーダー個数',{exact:true})).toHaveValue('1');
    await expect(first.getByLabel('サポートメンバーのオーダー個数',{exact:true})).toHaveValue('1');
    await expect(first.getByLabel('外部講師のオーダー個数',{exact:true})).toHaveValue('1');
    await expect(first.getByLabel('参加者のオーダー個数',{exact:true})).toHaveValue('0');
    await onlyLunchTarget(first,'外部講師');
    await first.getByLabel('外部講師のオーダー個数',{exact:true}).fill('2');
    await first.getByLabel('1食あたりの費用（円）',{exact:true}).fill('900');
    await first.getByLabel('お店・注文先',{exact:true}).fill('UI検証の登録時弁当店');
    assert.equal(db.prepare('SELECT count(*) n FROM seminars').get().n,0);
    if(db.prepare("SELECT name FROM sqlite_master WHERE name='event_staff'").get())assert.equal(db.prepare('SELECT count(*) n FROM event_staff').get().n,0);
    await layout('登録画面の出欠と昼食');await screenshot('registration-extras');
    await page.route(`${base}/api/seminars`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'検証用の一括保存エラー'})}),{times:1});
    await page.getByRole('button',{name:'登録する',exact:true}).click();
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('検証用の一括保存エラー');
    await expect(lecturer.getByRole('radio',{name:'午前のみ',exact:true})).toBeChecked();
    await expect(first.getByLabel('外部講師のオーダー個数',{exact:true})).toHaveValue('2');
    await page.getByRole('button',{name:'登録する',exact:true}).click();
    await expect(page.getByRole('heading',{name:'UI検証・登録時の出欠と昼食',exact:true})).toBeVisible();
    const sid=Number(new URL(page.url()).pathname.split('/')[2]);
    assert.equal(db.prepare('SELECT count(*) n FROM event_staff WHERE seminar_id=?').get(sid).n,3);
    assert.equal(db.prepare('SELECT count(*) n FROM event_lunch_plans WHERE seminar_id=?').get(sid).n,1);
    await page.goto(`${base}/seminars/${sid}/edit`);await expandEventForm();
    await expect(lecturer.getByRole('radio',{name:'午前のみ',exact:true})).toBeChecked();
    await expect(first.getByLabel('外部講師のオーダー個数',{exact:true})).toHaveValue('2');
    await lecturer.getByRole('radio',{name:'欠席',exact:true}).click();
    await first.getByLabel('外部講師のオーダー個数',{exact:true}).fill('4');
    await expect(first.getByLabel('外部講師のオーダー個数',{exact:true})).toHaveValue('4');
    const saved=db.prepare('SELECT * FROM event_lunch_plans WHERE seminar_id=?').get(sid);
    const concurrent=await page.request.patch(`${base}/api/seminars/${sid}/lunch/${saved.id}`,{headers:{Origin:base},data:{...JSON.parse(saved.input_json),quantity:3,quantities:{EXTERNAL_LECTURER:3},version:saved.version,schedule:['2027-10-01']}});
    assert.equal(concurrent.status(),200);
    await page.getByRole('button',{name:'変更を保存',exact:true}).click();
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('別の操作で更新');
    await expect(first.getByLabel('外部講師のオーダー個数',{exact:true})).toHaveValue('4');
    const stored=db.prepare('SELECT responses_json FROM event_staff WHERE seminar_id=? AND name=?').get(sid,'UI検証の架空講師');
    assert.equal(JSON.parse(stored.responses_json)['2027-10-01'],'AM_ONLY');
    page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'出欠・昼食を再取得',exact:true}).click();
    await expect(first.getByLabel('外部講師のオーダー個数',{exact:true})).toHaveValue('3');
    await lecturer.getByRole('radio',{name:'欠席',exact:true}).click();
    await first.getByLabel('外部講師のオーダー個数',{exact:true}).fill('4');
    await food.getByRole('button',{name:'＋ 昼食手配を追加',exact:true}).click();
    const second=food.getByRole('group',{name:'昼食手配 2',exact:true});
    await onlyLunchTarget(second,'サポートメンバー');
    await second.getByRole('checkbox',{name:'参加者',exact:true}).check();
    await second.getByLabel('参加者のオーダー個数',{exact:true}).fill('3');
    await second.getByLabel('サポートメンバーのオーダー個数',{exact:true}).fill('1');await second.getByLabel('1食あたりの費用（円）',{exact:true}).fill('700');
    await page.getByRole('button',{name:'変更を保存',exact:true}).click();
    await expect(page.getByRole('heading',{name:'UI検証・登録時の出欠と昼食',exact:true})).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM event_lunch_plans WHERE seminar_id=?').get(sid).n,2);
    const multi=JSON.parse(db.prepare('SELECT input_json FROM event_lunch_plans WHERE seminar_id=? ORDER BY id DESC').get(sid).input_json);
    assert.deepEqual(multi.targets,['SUPPORT','PARTICIPANT']);assert.deepEqual(multi.quantities,{SUPPORT:1,PARTICIPANT:3});assert.equal(multi.quantity,4);
    assert.equal(JSON.parse(db.prepare('SELECT responses_json FROM event_staff WHERE seminar_id=? AND name=?').get(sid,'UI検証の架空講師').responses_json)['2027-10-01'],'ABSENT');
    await page.getByRole('link',{name:'昼食の手配',exact:true}).click();
    const card=page.getByRole('article').filter({hasText:'UI検証の登録時弁当店'});
    await card.getByRole('button',{name:'編集',exact:true}).click();
    const editor=page.getByRole('form',{name:'昼食の手配編集',exact:true});
    await editor.getByLabel('外部講師のオーダー個数',{exact:true}).fill('5');await editor.getByRole('button',{name:'保存する',exact:true}).click();
    await expect(card).toContainText('¥4,500');
    await page.goto(`${base}/seminars/${sid}`);page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'削除',exact:true}).click();
    await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  });
  await step('複数回の日別開催方法・再受講料金・登録エラーからの再保存',async()=>{
    await page.goto(`${base}/seminars/new`);await expandEventForm();
    await page.getByLabel('セミナー名',{exact:false}).fill('UI検証・各回別イベント');
    await page.getByLabel('開催回数',{exact:false}).selectOption('MULTIPLE');
    await page.getByLabel('開催日 1',{exact:true}).fill('2027-08-01');
    await page.getByRole('button',{name:'＋ 日程を追加',exact:true}).click();
    await page.getByLabel('開催日 2',{exact:true}).fill('2027-08-08');
    await page.getByLabel('2027-08-01の開催方法',{exact:true}).selectOption('ONSITE');
    await page.getByLabel('2027-08-08の開催方法',{exact:true}).selectOption('ONLINE');
    await page.getByLabel('歯科医師（円）',{exact:true}).fill('10001');
    await page.getByLabel('歯科医師・再受講1回（円）',{exact:true}).fill('550');
    await expect(page.getByLabel('タスク期限の基準日',{exact:true})).toHaveCount(0);
    await expect(page.getByRole('checkbox',{name:'種別のテンプレートからタスクを自動生成する',exact:true})).toHaveCount(0);
    await page.route(`${base}/api/seminars`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'検証用のイベント保存エラー'})}),{times:1});
    await page.getByRole('button',{name:'登録する',exact:true}).click();
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('検証用のイベント保存エラー');
    await expect(page.getByLabel('歯科医師・再受講1回（円）',{exact:true})).toHaveValue('550');
    await page.getByRole('button',{name:'登録する',exact:true}).click();
    await expect(page.getByRole('heading',{name:'UI検証・各回別イベント',exact:true})).toBeVisible();
    const sid=Number(new URL(page.url()).pathname.split('/')[2]);
    await openSystemMenu();await page.getByRole('link',{name:'HOME',exact:true}).click();
    const home=page.locator('.app-workspace-content');
    await expect(home.getByRole('heading',{name:'UI検証・各回別イベント 第1回',exact:true})).toBeVisible();
    await expect(home.getByRole('heading',{name:'UI検証・各回別イベント 第2回',exact:true})).toBeVisible();
    await openSystemMenu();await page.getByRole('link',{name:'イベント一覧',exact:true}).click();
    await expect(page.getByRole('heading',{name:'UI検証・各回別イベント 第1回',exact:true})).toBeVisible();
    await expect(page.getByRole('heading',{name:'UI検証・各回別イベント 第2回',exact:true})).toBeVisible();
    await page.goto(`${base}/seminars/${sid}`);
    const row=db.prepare('SELECT * FROM seminars WHERE id=?').get(sid);
    assert.deepEqual(JSON.parse(row.session_delivery_methods),{'2027-08-01':'ONSITE','2027-08-08':'ONLINE'});
    assert.equal(JSON.parse(row.repeat_fees).dentist,550);assert.equal(row.fee_dentist,10001);
    await expect(page.getByText('歯科医師：¥550／回',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'自動生成',exact:true}).click();
    const text=await page.getByRole('textbox').inputValue();
    assert.ok(text.includes('2027年8月1日：現地開催'));assert.ok(text.includes('2027年8月8日：オンライン'));assert.ok(text.includes('再受講用'));
    await page.getByRole('button',{name:'キャンセル',exact:true}).click();
    await page.getByRole('link',{name:'編集',exact:true}).click();await expandEventForm();
    await expect(page.getByLabel('2027-08-08の開催方法',{exact:true})).toHaveValue('ONLINE');
    await expect(page.getByLabel('歯科医師・再受講1回（円）',{exact:true})).toHaveValue('550');
    await page.getByRole('button',{name:'変更を保存',exact:true}).click();
    await expect(page.getByRole('heading',{name:'UI検証・各回別イベント',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'講師・サポートの出欠予定',exact:true}).click();
    const board=page.getByRole('region',{name:'研究会名簿から出欠登録',exact:true});
    await expect(board).toBeVisible();
    const lecturer=board.getByRole('group',{name:'UI検証の架空講師の出欠',exact:true});
    const support=board.getByRole('group',{name:'UI検証の架空サポートの出欠',exact:true});
    const lecturerRow=lecturer.locator('..'),supportRow=support.locator('..');
    await expect(lecturerRow).toHaveClass(/text-black/);
    await expect(lecturer.getByRole('radio',{name:'未登録',exact:true})).toBeChecked();
    await lecturer.getByRole('radio',{name:'出席',exact:true}).click();
    await expect(lecturerRow).toHaveClass(/text-green-700/);
    await expect(lecturer.getByRole('radio',{name:'欠席',exact:true})).toBeEnabled();
    await support.getByRole('radio',{name:'欠席',exact:true}).click();
    await expect(supportRow).toHaveClass(/text-slate-500/);
    await expect(support.getByRole('radio',{name:'出席',exact:true})).toBeEnabled();
    await layout('イベントごとの名簿出欠登録');await screenshot('attendance-roster');
    await board.getByLabel('出欠を登録する開催日',{exact:true}).selectOption('2027-08-08');
    await expect(lecturerRow).toHaveClass(/text-black/);await expect(lecturer.getByRole('radio',{name:'未登録',exact:true})).toBeChecked();
    await lecturer.getByRole('radio',{name:'欠席',exact:true}).click();await expect(lecturerRow).toHaveClass(/text-slate-500/);
    await expect(board.getByLabel('出欠を登録する開催日',{exact:true})).toBeEnabled();
    await board.getByLabel('出欠を登録する開催日',{exact:true}).selectOption('2027-08-01');
    await expect(lecturerRow).toHaveClass(/text-green-700/);
    await page.route(`${base}/api/seminars/${sid}/staff-attendance/roster`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'検証用のラジオ保存エラー'})}),{times:1});
    await lecturer.getByRole('radio',{name:'欠席',exact:true}).click();
    await expect(board.getByRole('alert')).toContainText('検証用のラジオ保存エラー');
    await expect(lecturerRow).toHaveClass(/text-green-700/);await expect(lecturer.getByRole('radio',{name:'出席',exact:true})).toBeChecked();
    await lecturer.getByRole('radio',{name:'欠席',exact:true}).click();await expect(lecturerRow).toHaveClass(/text-slate-500/);
    await expect(lecturer.getByRole('radio',{name:'未登録',exact:true})).toBeEnabled();
    await lecturer.getByRole('radio',{name:'未登録',exact:true}).click();await expect(lecturerRow).toHaveClass(/text-black/);
    await expect(board.getByLabel('出欠を登録する開催日',{exact:true})).toBeEnabled();
    await page.reload();await expect(lecturer.getByRole('radio',{name:'未登録',exact:true})).toBeChecked();
    await board.getByLabel('出欠を登録する開催日',{exact:true}).selectOption('2027-08-08');
    await expect(lecturer.getByRole('radio',{name:'欠席',exact:true})).toBeChecked();
    await page.goto(`${base}/seminars/${sid}`);await expect(page.getByRole('heading',{name:'UI検証・各回別イベント',exact:true})).toBeVisible();
    page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'削除',exact:true}).click();
    await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
    await page.goto(`${base}/seminars/new`);await expandEventForm();await page.getByLabel('セミナー名',{exact:false}).fill('UI検証・日程未定');
    await expect(page.getByLabel(/^開催方法(?:\s*\*)?$/)).toHaveCount(0);await page.getByLabel('開催回数',{exact:false}).selectOption('SINGLE');
    await page.getByRole('button',{name:'登録する',exact:true}).click();await expect(page.getByRole('heading',{name:'UI検証・日程未定',exact:true})).toBeVisible();
    page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'削除',exact:true}).click();await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  });

  await step('イベント作成とタスク自動生成の停止', async () => {
    await openSystemMenu();await page.getByRole('link', { name: '＋ 新規イベント', exact: true }).click();await expandEventForm();
    await page.getByLabel('セミナー名', { exact: false }).fill(eventName);
    await expect(page.getByLabel('イベント定員（人）', { exact: true })).toHaveValue('');
    await page.getByLabel('イベント定員（人）', { exact: true }).fill('2');
    await expect(page.getByLabel(/^開催方法(?:\s*\*)?$/)).toHaveCount(0);
    const occurrence = page.getByLabel('開催回数', { exact: false });
    assert.equal(await occurrence.inputValue(), '');
    await page.getByRole('button', { name: '登録する', exact: true }).click();
    assert.equal(await occurrence.evaluate(element => element.validity.valueMissing), true);
    await expect(occurrence).toHaveAttribute('aria-invalid','true');
    await expect(occurrence).toHaveCSS('border-top-color','rgb(220, 38, 38)');
    await occurrence.selectOption('SINGLE');
    await expect(occurrence).not.toHaveAttribute('aria-invalid','true');
    await expect(page.getByRole('button', { name: '＋ 日程を追加', exact: true })).toHaveCount(0);
    await occurrence.selectOption('MULTIPLE');
    await page.getByLabel('会場台帳から選択', { exact: true }).selectOption(String(venueId));
    await expect(page.getByLabel('会場名・住所', { exact: true })).toHaveValue('UI検証の架空会場 / 第1会議室 / UI検証の架空住所');
    await page.getByRole('button', { name: '参考料金を会場費に入力', exact: true }).click();
    await expect(page.getByLabel('会場費（円）', { exact: true })).toHaveValue('10000');
    await page.getByLabel('会場費（円）', { exact: true }).fill('15001');
    await page.getByLabel('会場名・住所', { exact: true }).fill('UI検証の会場・配信拠点');
    await page.getByLabel('開催日 1', { exact: true }).fill('2027-06-01');
    await page.getByLabel('2027-06-01の開催方法',{exact:true}).selectOption(method);
    await page.getByLabel('歯科医師・再受講1回（円）',{exact:true}).fill('550');
    await expect(page.getByLabel('2027-06-01の時刻を設定', { exact: true })).not.toBeChecked();
    await expect(page.getByLabel('2027-06-01の開始時刻', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('研究会講師（主担当・任意）', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('研究会サポートメンバー 1',{exact:true})).toHaveCount(0);
    await page.getByLabel('歯科医師（円）', { exact: true }).fill('10000');
    await page.getByLabel('懇親会の開催', { exact: true }).selectOption('HELD');
    await expect(page.getByLabel('懇親会の開催日',{exact:true})).toHaveValue('2027-06-01');
    await expect(page.getByLabel('懇親会の開始時刻',{exact:true})).toHaveAttribute('data-minute-step','10');
    await page.getByLabel('懇親会の開催日',{exact:true}).fill('2027-06-01');await page.getByLabel('懇親会の開始時刻',{exact:true}).selectOption('18:30');
    await page.getByLabel('懇親会の終了日',{exact:true}).fill('2027-06-01');await page.getByLabel('懇親会の終了時刻',{exact:true}).selectOption('20:30');
    await page.getByLabel('懇親会の場所・住所', { exact: true }).fill('UI検証の架空レストラン');
    await page.getByLabel('懇親会の参加人数（人）',{exact:true}).fill('10');
    const audience=page.getByRole('group',{name:'主な参加対象（複数選択可）',exact:true});
    for(const name of ['歯科衛生士','歯科医師','その他'])await expect(audience.getByRole('checkbox',{name,exact:true})).toBeChecked();
    await audience.getByRole('checkbox',{name:'歯科医師',exact:true}).uncheck();
    await audience.getByRole('checkbox',{name:'その他',exact:true}).uncheck();
    await page.getByLabel('懇親会の参加費（1人あたり・円）', { exact: true }).fill('5000');
    await layout('イベント登録');
    await page.getByRole('button', { name: '登録する', exact: true }).click();
    await expect(page.getByRole('heading', { name: eventName, exact: true })).toBeVisible();
    eventId = Number(new URL(page.url()).pathname.split('/')[2]);
    assert.ok(eventId > 0);
    assert.equal(db.prepare('SELECT capacity FROM seminars WHERE id=?').get(eventId).capacity, 2);
    assert.deepEqual(JSON.parse(db.prepare('SELECT audience_roles FROM seminars WHERE id=?').get(eventId).audience_roles),['dental_hygienist']);
    assert.equal(db.prepare('SELECT venue_id FROM seminars WHERE id=?').get(eventId).venue_id, venueId);
    assert.equal(db.prepare('SELECT delivery_method FROM seminars WHERE id=?').get(eventId).delivery_method, method);
    assert.equal(db.prepare('SELECT count(*) n FROM event_tasks WHERE seminar_id=?').get(eventId).n, 0);
    // Seed an archived record directly in the isolated fixture, outside application APIs.
    createTaskStore(db).createTask(eventId,{title:'UI検証・保管する過去のタスク',due_date:'2027-06-01',status:'IN_PROGRESS'},1);
    db.prepare('UPDATE seminars SET lecturer_name=?,lecturer_role=?,assistant_members=? WHERE id=?').run('UI検証の架空講師','SOCIETY_LECTURER',JSON.stringify(['UI検証の架空サポート']),eventId);
    assert.equal(db.prepare('SELECT occurrence_type FROM seminars WHERE id=?').get(eventId).occurrence_type, 'MULTIPLE');
    assert.equal(db.prepare('SELECT event_times FROM seminars WHERE id=?').get(eventId).event_times, '{}');
    await expect(page.getByText('2027年6月1日', { exact: true })).toBeVisible();
    await layout('イベント詳細');
  });
  await step('旧タスク画面・APIの停止と保管済み記録の保持',async()=>{
    const snapshot=()=>Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%task%' ORDER BY name").all().map(({name})=>[name,db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all()]));
    const old=snapshot();
    const root=`/api/seminars/${eventId}/tasks`;
    for(const [url,methods] of [[root,['GET','POST']],[root+'/initialize',['POST']],[root+'/1',['GET','PATCH','DELETE']],[root+'/1/mail',['GET','PATCH']],[root+'/1/mail/send',['POST']],[root+'/1/role-link',['GET','PUT']],[root+'/template-preview',['POST']],[root+'/apply-templates',['POST']],['/api/task-templates',['GET','POST']],['/api/task-templates/1',['PATCH']],['/api/dashboard',['GET']]])for(const method of methods){
      const result=await page.request.fetch(base+url,{method,headers:{Origin:base},...(method==='GET'?{}:{data:{}})});
      assert.equal(result.status(),410,method+' '+url);assert.equal((await result.json()).code,'TASK_MANAGEMENT_RETIRED');
    }
    const calls=[],listener=request=>{if(/\/api\/seminars\/[^/]+\/tasks/.test(request.url()))calls.push(request.url());};page.on('request',listener);
    await page.goto(`${base}/seminars/${eventId}/tasks`);await expect(page.getByRole('heading',{name:eventName,exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'タスク・期限管理',exact:true})).toHaveCount(0);
    await page.goto(base+'/task-templates');await expect(page.getByRole('heading',{name:'システム設定',exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'タスクテンプレート',exact:true})).toHaveCount(0);
    await page.goto(`${base}/seminars/${eventId}/email-templates`);await expect(page.getByRole('heading',{name:eventName,exact:true})).toBeVisible();
    const directory=await (await page.request.get(base+'/api/member-page')).json(),person=directory.members[0];
    const own=await (await page.request.get(base+'/api/member-page?member_id='+person.id)).json();
    for(const event of own.events){assert.deepEqual(event.tasks,[]);assert.ok(event.alerts.every(alert=>!['OVERDUE','DUE_SOON'].includes(alert.kind)));}
    await page.goto(base+'/my-page');await page.getByLabel('自分の名前',{exact:true}).selectOption(String(person.id));
    await expect(page.getByRole('heading',{name:person.name+'さんの予定・担当',exact:true})).toBeVisible();
    await expect(page.getByText('担当タスク・進捗',{exact:false})).toHaveCount(0);
    await expect(page.getByText('出欠を確認・登録',{exact:true}).first()).toBeVisible();
    await layout('タスクを除いた個人ページ');await screenshot('member-without-tasks');
    await page.goto(`${base}/seminars/${eventId}`);await expect(page.getByRole('heading',{name:eventName,exact:true})).toBeVisible();
    page.off('request',listener);assert.deepEqual(calls,[]);assert.deepEqual(snapshot(),old);
  });
  await step('イベント概要の項目移動・案内文の取消・削除の取消と保存内容の保持',async()=>{
    await page.goto(`${base}/seminars/${eventId}`);await expect(page.getByRole('heading',{name:eventName,exact:true})).toBeVisible();
    const before=db.prepare('SELECT * FROM seminars WHERE id=?').get(eventId),url=page.url(),mutations=[];
    const listener=request=>{if(['POST','PATCH','DELETE'].includes(request.method()))mutations.push(request.url());};page.on('request',listener);
    const jumps=page.getByRole('navigation',{name:'概要の項目へ移動',exact:true});
    for(const [label,id] of [['基本情報','overview-basics'],['参加費・会場','overview-fees'],['SNS案内文','overview-sns'],['進行チェック','overview-checklist']]){
      await jumps.getByRole('button',{name:label,exact:true}).click();await expect(page.locator('#'+id)).toBeFocused();assert.equal(page.url(),url);
    }
    const sns=page.locator('#overview-sns');await sns.getByRole('button',{name:'自動生成',exact:true}).click();assert.ok((await sns.getByRole('textbox').inputValue()).includes(eventName));await sns.getByRole('button',{name:'キャンセル',exact:true}).click();await expect(sns.getByRole('textbox')).toHaveCount(0);
    page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('button',{name:'削除',exact:true}).click();assert.equal(page.url(),url);
    assert.deepEqual(db.prepare('SELECT * FROM seminars WHERE id=?').get(eventId),before);assert.deepEqual(mutations,[]);page.off('request',listener);
    await layout('イベント概要のデザイン');await screenshot('event-overview-design');
    await page.getByRole('link',{name:'参加者名簿を開く',exact:true}).click();await expect(page.getByRole('heading',{name:'参加者名簿',exact:true})).toBeVisible();await page.goto(`${base}/seminars/${eventId}`);await expect(page.getByRole('heading',{name:eventName,exact:true})).toBeVisible();assert.deepEqual(db.prepare('SELECT * FROM seminars WHERE id=?').get(eventId),before);
  });
  await step('任意の時刻を設定・解除', async () => {
    await page.goto(`${base}/seminars/${eventId}/edit`);await expandEventForm();
    await page.getByLabel('2027-06-01の時刻を設定', { exact: true }).check();
    await expect(page.getByRole('button',{name:/ダイアル/})).toHaveCount(0);
    await expect(page.getByLabel('2027-06-01の開始時刻',{exact:true})).toHaveAttribute('data-minute-step','10');
    await page.getByLabel('2027-06-01の開始時刻',{exact:true}).selectOption('09:30');
    await expect(page.getByLabel('2027-06-01の開始時刻',{exact:true})).toHaveValue('09:30');
    await page.getByLabel('2027-06-01の終了時刻', { exact: true }).selectOption('16:30');
    await layout('任意の時刻設定');
    await page.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.getByText(/^2027年6月1日 09:30〜16:30（日本時間）/)).toBeVisible();
    await page.goto(`${base}/seminars/${eventId}/edit`);await expandEventForm();
    await page.getByLabel('2027-06-01の時刻を設定', { exact: true }).uncheck();
    await page.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.getByText('2027年6月1日', { exact: true })).toBeVisible();
    assert.equal(db.prepare('SELECT event_times FROM seminars WHERE id=?').get(eventId).event_times, '{}');
  });
  await step('申込からの自動収入と協賛費・調整・支出見積もり',async()=>{
    const participantIds=[];
    for(const name of ['見積もり用の申込1','見積もり用の申込2']){const response=await page.request.post(`${base}/api/seminars/${eventId}/participants`,{headers:{Origin:base},data:{name,role:'dentist'}});assert.equal(response.status(),201);participantIds.push((await response.json()).id);}
    await page.getByRole('link',{name:'収支概算',exact:true}).click();
    await expect(page.getByText('参加費収入：¥20,000（申込 2名）',{exact:true})).toBeVisible();
    await page.getByLabel('協賛費（円）',{exact:true}).fill('10000');await page.getByLabel('参加費収入の調整（円）',{exact:true}).fill('-1000');await page.getByLabel('その他支出（円）',{exact:true}).fill('500');
    await page.getByRole('button',{name:'概算設定を保存',exact:true}).click();await expect(page.getByRole('status')).toContainText('保存しました');
    await expect(page.getByRole('heading',{name:'収入小計',exact:true}).locator('..')).toContainText('¥29,000');await expect(page.getByRole('heading',{name:'支出小計',exact:true}).locator('..')).toContainText('¥15,501');
    await layout('イベントの収支概算');await screenshot('event-finance');
    for(const pid of participantIds)assert.equal((await page.request.delete(`${base}/api/seminars/${eventId}/participants/${pid}`,{headers:{Origin:base}})).status(),200);
    await page.getByRole('button',{name:'最新の概算を取得',exact:true}).click();await expect(page.getByText('参加費収入：¥0（申込 0名）',{exact:true})).toBeVisible();
    await page.getByRole('link',{name:'← イベント詳細へ',exact:true}).click();
  });
  await step('会場台帳の編集競合・利用停止・イベント記録保持', async () => {
    await openSystemMenu();await page.getByRole('link', { name: '会場台帳', exact: true }).click();
    await page.getByRole('button', { name: '編集', exact: true }).click();
    const editor = page.getByRole('form', { name: '会場の編集', exact: true });
    await editor.getByLabel('設備・備品', { exact: true }).fill('競合時に保持する設備');
    const row = db.prepare('SELECT version FROM venues WHERE id=?').get(venueId);
    const concurrent = await page.request.patch(`${base}/api/venues/${venueId}`, { headers: { Origin: base }, data: { version: row.version, notes: '別操作による更新' } });
    assert.equal(concurrent.status(), 200);
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(editor.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('別の操作で更新');
    await expect(editor.getByLabel('設備・備品', { exact: true })).toHaveValue('競合時に保持する設備');
    await editor.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await page.getByRole('button', { name: '最新情報を取得', exact: true }).click();
    await page.getByRole('button', { name: '編集', exact: true }).click();
    await editor.getByLabel('住所', { exact: true }).fill('UI検証の変更後住所');
    await editor.getByLabel('参考料金（円）', { exact: true }).fill('20000');
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('保存しました');
    assert.deepEqual(db.prepare('SELECT venue,venue_fee FROM seminars WHERE id=?').get(eventId), { venue: 'UI検証の会場・配信拠点', venue_fee: 15001 });
    await page.route(`${base}/api/venues/${venueId}`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の利用停止エラー' }) }), { times: 1 });
    await page.getByRole('button', { name: '利用停止にする', exact: true }).click();
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)').filter({ hasText: '検証用の利用停止エラー' })).toBeVisible();
    assert.equal(db.prepare('SELECT active FROM venues WHERE id=?').get(venueId).active, 1);
    await page.getByRole('button', { name: '利用停止にする', exact: true }).click();
    await expect(page.getByRole('article')).toHaveCount(0);
    await page.getByLabel('利用状態', { exact: true }).selectOption('INACTIVE');
    await expect(page.getByRole('article')).toHaveCount(1);
    await page.getByRole('button', { name: '履歴', exact: true }).click();
    await expect(page.getByRole('heading', { name: '変更履歴（直近100件）', exact: true })).toBeVisible();
    await page.goto(`${base}/seminars/${eventId}/edit`);await expandEventForm();
    const picker = page.getByLabel('会場台帳から選択', { exact: true });
    await expect(picker).toBeEnabled();
    await expect(picker).toHaveValue(String(venueId));
    await expect(picker.locator('option:checked')).toContainText('利用停止');
    await expect(page.getByLabel('会場名・住所', { exact: true })).toHaveValue('UI検証の会場・配信拠点');
    await page.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.getByRole('heading', { name: eventName, exact: true })).toBeVisible();
    await openSystemMenu();await page.getByRole('link', { name: '会場台帳', exact: true }).click();
    await page.getByLabel('利用状態', { exact: true }).selectOption('INACTIVE');
    await page.getByRole('button', { name: '利用候補に戻す', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('利用候補に戻しました');
    await page.goto(`${base}/seminars/${eventId}/edit`);await expandEventForm();
    await expect(page.getByRole('button', { name: '会場情報を再転記', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '会場情報を再転記', exact: true }).click();
    await expect(page.getByLabel('会場名・住所', { exact: true })).toHaveValue('UI検証の架空会場 / 第1会議室 / UI検証の変更後住所');
    await page.getByRole('button', { name: '参考料金を会場費に入力', exact: true }).click();
    await expect(page.getByLabel('会場費（円）', { exact: true })).toHaveValue('20000');
    await page.getByLabel('会場名・住所', { exact: true }).fill('UI検証の会場・配信拠点');
    await page.getByLabel('会場費（円）', { exact: true }).fill('15000');
    await page.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.getByRole('heading', { name: eventName, exact: true })).toBeVisible();
  });
  await step('開催方法の編集・一覧・SNS案内文', async () => {
    for (const value of ['ONSITE', 'ONLINE', 'HYBRID', method]) {
      await page.getByRole('link', { name: '編集', exact: true }).click();await expandEventForm();
      await page.getByLabel('2027-06-01の開催方法',{exact:true}).selectOption(value);
      await page.getByRole('button', { name: '変更を保存', exact: true }).click();
      await expect(page.getByRole('heading', { name: eventName, exact: true })).toBeVisible();
      assert.equal(db.prepare('SELECT delivery_method FROM seminars WHERE id=?').get(eventId).delivery_method, value);
      await page.getByRole('button', { name: '自動生成', exact: true }).click();
      const sns = page.getByRole('textbox');
      await expect(sns).not.toHaveValue('');
      const text = await sns.inputValue();
      assert.ok(text.includes(methodLabels[value]));
      assert.equal(text.includes('UI検証の会場・配信拠点'), value !== 'ONLINE');
      await page.getByRole('button', { name: 'キャンセル', exact: true }).click();
    }
    await page.goto(base);
    await expect(page.getByText(`開催方法：${methodLabels[method]}`, { exact: true })).toBeVisible();
    await page.goto(`${base}/seminars/${eventId}`);
    await expect(page.getByRole('heading', { name: eventName, exact: true })).toBeVisible();
    await layout('開催方法編集後');
  });
  await step('懇親会の表示・変更・無料と未定・保存失敗時の入力保持', async () => {
    const card = page.getByRole('heading', { name: '懇親会', exact: true }).locator('..');
    await expect(card).toContainText('2027年06月01日 18:30（日本時間）');
    await expect(card).toContainText('¥5,000／人');
    await page.getByRole('link', { name: '編集', exact: true }).click();await expandEventForm();
    await page.getByLabel('懇親会の参加費（1人あたり・円）', { exact: true }).fill('0');
    await page.route(`${base}/api/seminars/${eventId}`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の懇親会保存エラー' }) }), { times: 1 });
    await page.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)').filter({ hasText: '検証用の懇親会保存エラー' })).toBeVisible();
    await expect(page.getByLabel('懇親会の場所・住所', { exact: true })).toHaveValue('UI検証の架空レストラン');
    await expect(page.getByLabel('懇親会の参加費（1人あたり・円）', { exact: true })).toHaveValue('0');
    await layout('懇親会の編集');
    await page.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.getByRole('heading', { name: eventName, exact: true })).toBeVisible();
    await expect(card).toContainText('無料（0円）');
    await page.getByRole('link', { name: '編集', exact: true }).click();await expandEventForm();
    await page.getByLabel('懇親会の開催', { exact: true }).selectOption('NOT_HELD');
    await page.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.getByRole('heading', { name: eventName, exact: true })).toBeVisible();
    await expect(card).toContainText('開催しない');
    await expect(card).not.toContainText('UI検証の架空レストラン');
    await page.getByRole('link', { name: '編集', exact: true }).click();await expandEventForm();
    await expect(page.getByLabel('懇親会の開催日', { exact: true })).toHaveValue('2027-06-01');
    await expect(page.getByLabel('懇親会の場所・住所', { exact: true })).toHaveValue('UI検証の架空レストラン');
    await page.getByLabel('懇親会の開催', { exact: true }).selectOption('UNDECIDED');
    await page.getByLabel('懇親会の参加費（1人あたり・円）', { exact: true }).fill('');
    await page.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.getByRole('heading', { name: eventName, exact: true })).toBeVisible();
    await expect(card).toContainText('未定');
    assert.equal(JSON.parse(db.prepare('SELECT social_gathering FROM seminars WHERE id=?').get(eventId).social_gathering).fee, null);
    await page.getByRole('link', { name: '編集', exact: true }).click();await expandEventForm();
    await page.getByLabel('懇親会の開催', { exact: true }).selectOption('HELD');
    await page.getByLabel('懇親会の参加費（1人あたり・円）', { exact: true }).fill('5000');
    await page.getByRole('button', { name: '変更を保存', exact: true }).click();
    await expect(page.getByRole('heading', { name: eventName, exact: true })).toBeVisible();
    await expect(card).toContainText('¥5,000／人');
    await expect(card).toContainText('¥50,000');await expect(card).toContainText('10名');
    await page.getByRole('link',{name:'編集',exact:true}).click();await expandEventForm();
    const timing=page.getByRole('group',{name:'懇親会の開催区分（複数選択可）',exact:true});
    for(const name of ['事前','終了後'])await timing.getByRole('checkbox',{name,exact:true}).check();
    const before=page.getByRole('group',{name:'事前の懇親会 1',exact:true}),after=page.getByRole('group',{name:'終了後の懇親会 1',exact:true});
    await before.getByLabel('懇親会の開催日',{exact:true}).fill('2027-05-31');await before.getByLabel('懇親会の開始時刻',{exact:true}).selectOption('18:00');
    await before.getByLabel('懇親会の場所・住所',{exact:true}).fill('UI検証の事前懇親会店');
    await before.getByLabel('懇親会の参加費（1人あたり・円）',{exact:true}).fill('10000');
    await before.getByLabel('懇親会の参加人数（人）',{exact:true}).fill('4');
    await after.getByLabel('懇親会の開催日',{exact:true}).fill('2027-06-09');await after.getByLabel('懇親会の開始時刻',{exact:true}).selectOption('18:00');
    await after.getByLabel('懇親会の場所・住所',{exact:true}).fill('UI検証の終了後懇親会店');
    await after.getByLabel('懇親会の参加費（1人あたり・円）',{exact:true}).fill('20000');
    await after.getByLabel('懇親会の参加人数（人）',{exact:true}).fill('8');
    await page.getByRole('button',{name:'＋ 開催日の懇親会を追加',exact:true}).click();
    const second=page.getByRole('group',{name:'開催日の懇親会 2',exact:true});
    await second.getByLabel('懇親会の場所・住所',{exact:true}).fill('UI検証の追加開催日店');
    await second.getByLabel('懇親会の参加費（1人あたり・円）',{exact:true}).fill('0');
    await second.getByLabel('懇親会の参加人数（人）',{exact:true}).fill('0');
    await timing.getByRole('checkbox',{name:'事前',exact:true}).uncheck();
    await page.getByRole('button',{name:'変更を保存',exact:true}).click();
    await expect(page.getByRole('heading',{name:eventName,exact:true})).toBeVisible();
    await expect(card).not.toContainText('UI検証の事前懇親会店');
    await page.getByRole('link',{name:'編集',exact:true}).click();await expandEventForm();
    await timing.getByRole('checkbox',{name:'事前',exact:true}).check();
    await expect(before.getByLabel('懇親会の参加費（1人あたり・円）',{exact:true})).toHaveValue('10000');
    await expect(before.getByLabel('懇親会の参加人数（人）',{exact:true})).toHaveValue('4');
    await layout('複数懇親会の編集');await screenshot('social-edit');
    await page.getByRole('button',{name:'変更を保存',exact:true}).click();
    await expect(page.getByRole('heading',{name:eventName,exact:true})).toBeVisible();
    for(const name of ['UI検証の事前懇親会店','UI検証の終了後懇親会店','UI検証の追加開催日店'])await expect(card).toContainText(name);
    const social=JSON.parse(db.prepare('SELECT social_gathering FROM seminars WHERE id=?').get(eventId).social_gathering);
    assert.equal(social.gatherings.length,4);assert.deepEqual(new Set(social.timings),new Set(['BEFORE','ON_DAY','AFTER']));
    await layout('懇親会の詳細');
    await screenshot('social-gathering');
  });
  await step('昼食の対象・人数・費用・店舗登録と競合・入力保持', async () => {
    await page.getByRole('link', { name: '昼食の手配', exact: true }).click();
    await page.getByRole('button', { name: '＋ 昼食の手配を追加', exact: true }).click();
    const editor = page.getByRole('form', { name: '昼食の手配編集', exact: true });
    await onlyLunchTarget(editor,'講師');
    await editor.getByLabel('その他の内訳', { exact: true }).fill('UI検証の架空講師3名');
    await editor.getByLabel('講師のオーダー個数', { exact: true }).fill('3');
    await editor.getByLabel('1食あたりの費用（円）', { exact: true }).fill('1200');
    await editor.getByLabel('送料などの追加費用（円）', { exact: true }).fill('500');
    await editor.getByLabel('お店・注文先', { exact: true }).fill('UI検証の架空弁当店');
    await editor.getByLabel('お店の連絡先・住所', { exact: true }).fill('架空の住所・連絡先');
    await editor.getByLabel('メニュー', { exact: true }).fill('UI検証の昼食セット');
    await editor.getByLabel('手配状態', { exact: true }).selectOption('ORDERED');
    await expect(editor).toContainText('合計費用：¥4,100');
    await layout('昼食の編集');
    const path = `${base}/api/seminars/${eventId}/lunch`;
    await page.route(path, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の昼食保存エラー' }) }), { times: 1 });
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(editor.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('検証用の昼食保存エラー');
    await expect(editor.getByLabel('お店・注文先', { exact: true })).toHaveValue('UI検証の架空弁当店');
    assert.equal(db.prepare('SELECT count(*) n FROM event_lunch_plans').get().n, 0);
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    const lecturer = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '講師の昼食', exact: true }) });
    await expect(lecturer).toContainText('¥4,100');
    await lecturer.getByRole('button', { name: '編集', exact: true }).click();
    await editor.getByLabel('講師のオーダー個数', { exact: true }).fill('5');
    const row = db.prepare('SELECT * FROM event_lunch_plans').get();
    const concurrent = await page.request.patch(`${path}/${row.id}`, { headers: { Origin: base }, data: {
      ...JSON.parse(row.input_json), quantity: 4, quantities:{LECTURER:4}, schedule: ['2027-06-01'], version: row.version,
    } });
    assert.equal(concurrent.status(), 200);
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(editor.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('別の操作で更新');
    await expect(editor.getByLabel('講師のオーダー個数', { exact: true })).toHaveValue('5');
    await editor.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await page.getByRole('button', { name: '最新情報を取得', exact: true }).click();
    await expect(lecturer).toContainText('¥5,300');
    await page.getByRole('button', { name: '＋ 昼食の手配を追加', exact: true }).click();
    await onlyLunchTarget(editor,'外部講師');
    await editor.getByLabel('外部講師のオーダー個数', { exact: true }).fill('2');
    await editor.getByLabel('1食あたりの費用（円）', { exact: true }).fill('1000');
    await editor.getByLabel('手配状態', { exact: true }).selectOption('CANCELLED');
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    const summary = page.getByRole('region', { name: '昼食の集計', exact: true });
    await expect(summary).toContainText('登録分の食数：4食');
    await expect(summary).toContainText('計算済みの費用：¥5,300');
    await page.getByLabel('対象で絞り込み', { exact: true }).selectOption({ label: '外部講師' });
    await expect(page.getByRole('article')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: '外部講師の昼食', exact: true })).toBeVisible();
    await page.getByLabel('対象で絞り込み', { exact: true }).selectOption('ALL');
    await page.getByText('変更履歴（直近100件）', { exact: true }).click();
    await expect(page.getByText(`対象 #${row.id}・操作アカウント #1`, { exact: true }).first()).toBeVisible();
    await layout('昼食の一覧'); await screenshot('lunch');
    await page.goto(`${base}/seminars/${eventId}`);
  });
  await step('講師・サポートの出欠予定登録・競合・入力保持', async () => {
    await page.getByRole('link', { name: '講師・サポートの出欠予定', exact: true }).click();
    await page.getByRole('button', { name: '登録済みの講師・スタッフ名を取り込む', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('2名');
    await page.getByRole('button', { name: '登録済みの講師・スタッフ名を取り込む', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('0名');
    const lecturerCard = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'UI検証の架空講師', exact: true }) });
    await lecturerCard.getByRole('button', { name: '編集', exact: true }).click();
    const editor = page.getByRole('form', { name: '出欠予定の編集', exact: true });
    await editor.getByLabel('2027-06-01の出欠予定', { exact: true }).selectOption('ATTENDING');
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(lecturerCard).toContainText('出席予定');
    await page.getByRole('button', { name: '＋ メンバーを追加', exact: true }).click();
    assert.deepEqual(await editor.getByLabel('役割', { exact: true }).locator('option:not([disabled])').allTextContents(), ['外部講師','研究会講師','研究会サポートメンバー']);
    await editor.getByLabel('氏名（必須）', { exact: true }).selectOption('UI検証の追加サポート');
    await editor.getByLabel('2027-06-01の出欠予定', { exact: true }).selectOption('ABSENT');
    const path = `${base}/api/seminars/${eventId}/staff-attendance`;
    await page.route(path, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の出欠保存エラー' }) }), { times: 1 });
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(editor.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('検証用の出欠保存エラー');
    await expect(editor.getByLabel('氏名（必須）', { exact: true })).toHaveValue('UI検証の追加サポート');
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('保存しました');
    const supportCard = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'UI検証の追加サポート', exact: true }) });
    await supportCard.getByRole('button', { name: '編集', exact: true }).click();
    const person = db.prepare('SELECT * FROM event_staff WHERE name=?').get('UI検証の追加サポート');
    const concurrent = await page.request.patch(`${path}/${person.id}`, { headers: { Origin: base }, data: {
      name: person.name, role: person.role, schedule: ['2027-06-01'], responses: { '2027-06-01': 'TENTATIVE' }, version: person.version,
    } });
    assert.equal(concurrent.status(), 200);
    await editor.getByLabel('氏名（必須）', { exact: true }).selectOption('競合時に保持する氏名');
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(editor.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('別の操作で更新');
    await expect(editor.getByLabel('氏名（必須）', { exact: true })).toHaveValue('競合時に保持する氏名');
    await editor.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await page.getByRole('button', { name: '最新情報を取得', exact: true }).click();
    await expect(supportCard).toContainText('調整中');
    await page.getByLabel('役割で絞り込み', { exact: true }).selectOption('SOCIETY_LECTURER');
    await expect(page.getByRole('article')).toHaveCount(1);
    await page.getByLabel('役割で絞り込み', { exact: true }).selectOption('ALL');
    await page.getByText('変更履歴（直近100件）', { exact: true }).click();
    await expect(page.getByText(`対象 #${person.id}・操作アカウント #1`, { exact: true }).first()).toBeVisible();
    await layout('講師・サポート出欠予定');
    await screenshot('staff-attendance');
    await page.goto(`${base}/seminars/${eventId}`);
  });




  await step('開催日変更と過去タスクの期限保持',async()=>{
    const before=db.prepare('SELECT * FROM event_tasks WHERE seminar_id=? ORDER BY id').all(Number(eventId));
    await page.goto(`${base}/seminars/${eventId}/reschedule`);
    await page.getByLabel('開催日 1',{exact:true}).fill('2027-07-01');
    await page.getByRole('button',{name:'変更内容をプレビュー',exact:true}).click();
    await expect(page.getByRole('heading',{name:'開催日の変更前後を確認',exact:true})).toBeVisible();
    await expect(page.getByText('全タスクで扱いを選択してください。',{exact:false})).toHaveCount(0);
    await layout('開催日変更プレビュー');await screenshot('reschedule-preview');
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'確認して開催日を変更',exact:true}).click();
    await expect(page.getByRole('status')).toContainText('開催日を変更');
    assert.equal(db.prepare('SELECT dates FROM seminars WHERE id=?').get(eventId).dates,'["2027-07-01"]');
    assert.deepEqual(db.prepare('SELECT * FROM event_tasks WHERE seminar_id=? ORDER BY id').all(Number(eventId)),before);
  });
  await step('日程変更後の昼食確認・旧日程保持・削除失敗の再試行', async () => {
    await page.goto(`${base}/seminars/${eventId}/lunch`);
    await expect(page.getByRole('status').filter({ hasText: '旧日程の手配が残っています' })).toBeVisible();
    const lecturer = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '講師の昼食', exact: true }) });
    await expect(lecturer).toContainText('2027-06-01（旧日程）');
    await lecturer.getByRole('button', { name: '編集', exact: true }).click();
    const editor = page.getByRole('form', { name: '昼食の手配編集', exact: true });
    await editor.getByLabel('昼食の日程', { exact: true }).selectOption('2027-07-01');
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(lecturer).toContainText('2027-07-01');
    await expect(lecturer).toContainText('UI検証の架空弁当店');
    await expect(page.getByRole('status').filter({ hasText: '旧日程の手配が残っています' })).toHaveCount(0);
    const cancelled = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '外部講師の昼食', exact: true }) });
    const row = db.prepare("SELECT id FROM event_lunch_plans WHERE json_extract(input_json,'$.target')='EXTERNAL_LECTURER'").get();
    const before = db.prepare('SELECT count(*) n FROM event_lunch_plans').get().n;
    await cancelled.getByText('詳細', { exact: true }).click();
    await page.route(`${base}/api/seminars/${eventId}/lunch/${row.id}`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の昼食削除エラー' }) }), { times: 1 });
    page.once('dialog', dialog => dialog.accept());
    await cancelled.getByRole('button', { name: '削除', exact: true }).click();
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)').filter({ hasText: '検証用の昼食削除エラー' })).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM event_lunch_plans').get().n, before);
    page.once('dialog', dialog => dialog.accept());
    await cancelled.getByRole('button', { name: '削除', exact: true }).click();
    await expect(cancelled).toHaveCount(0);
    await layout('日程変更後の昼食');
  });
  await step('日程変更後の出欠予定の再確認と旧記録保持', async () => {
    await page.goto(`${base}/seminars/${eventId}/staff-attendance`);
    const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'UI検証の架空講師', exact: true }) });
    await expect(card).toContainText('2027-07-01');
    await expect(card).toContainText('未回答');
    await card.getByText('旧日程の登録内容', { exact: true }).click();
    await expect(card).toContainText('2027-06-01：出席予定');
    await card.getByRole('button', { name: '編集', exact: true }).click();
    const editor = page.getByRole('form', { name: '出欠予定の編集', exact: true });
    await editor.getByLabel('2027-07-01の出欠予定', { exact: true }).selectOption('TENTATIVE');
    await editor.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(card).toContainText('調整中');
    await expect(card).toContainText('2027-06-01：出席予定');
    const removed = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'UI検証の追加サポート', exact: true }) });
    const before = db.prepare('SELECT count(*) n FROM event_staff').get().n;
    const personId = db.prepare('SELECT id FROM event_staff WHERE name=?').get('UI検証の追加サポート').id;
    await page.route(`${base}/api/seminars/${eventId}/staff-attendance/${personId}`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の出欠削除エラー' }) }), { times: 1 });
    page.once('dialog', dialog => dialog.accept());
    await removed.getByRole('button', { name: '削除', exact: true }).click();
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)').filter({ hasText: '検証用の出欠削除エラー' })).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM event_staff').get().n, before);
    page.once('dialog', dialog => dialog.accept());
    await removed.getByRole('button', { name: '削除', exact: true }).click();
    await expect(removed).toHaveCount(0);
    await layout('日程変更後の出欠予定');
  });
  await step('参加者登録・入金・出席・編集', async () => {
    await page.goto(`${base}/seminars/${eventId}/participants`);
    await expectReceptionCounts([0,0,0,0]);
    await page.getByRole('button', { name: '＋ 参加者を追加', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '参加者を追加', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('group')).toHaveCount(3);
    const bounds = await dialog.boundingBox();
    assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height + 1, 'participant dialog fits the viewport');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: '＋ 参加者を追加', exact: true })).toBeFocused();
    await page.getByRole('button', { name: '＋ 参加者を追加', exact: true }).click();
    await page.locator('#participant-name').fill('UI検証専用の架空参加者');
    await page.getByLabel('職種', { exact: true }).selectOption('dentist');
    await page.getByLabel('メールアドレス', { exact: true }).fill('participant@example.invalid');
    await page.getByLabel('領収書No.', { exact: true }).fill('TEST-001');
    await page.getByLabel('請求額（円）', { exact: true }).fill('10000');
    await page.route(`${base}/api/seminars/${eventId}/participants`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の保存エラー' }) }), { times: 1 });
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('検証用の保存エラー');
    assert.equal(db.prepare('SELECT count(*) n FROM participants').get().n, 0);
    await expect(page.locator('#participant-name')).toHaveValue('UI検証専用の架空参加者');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('UI検証専用の架空参加者', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(page.getByRole('region', { name: '定員・申込人数', exact: true }).getByText('申込人数（名簿登録数）', { exact: true }).locator('..')).toContainText('1名');
    await expect(page.getByRole('button', { name: '領収書を発行', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '領収書', exact: true }).last()).toHaveCount(0);
    await showParticipantDetails();
    await expect(page.getByText('差額：入金額未確認', { exact: true }).filter({ visible: true })).toBeVisible();
    await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('button', { name: '入金登録', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '参加者を編集', exact: true })).toBeVisible();
    await expect(page.getByLabel('請求額（円）', { exact: true })).toHaveValue('10000');
    await page.getByLabel('確認した入金額（円）', { exact: true }).fill('8800');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await showParticipantDetails();
    await expect(page.getByRole('button', { name: '入金確認を取り消す', exact: true })).toBeVisible();
    await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('button', { name: '出席にする', exact: true }).click();
    await expect(page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('button', { name: '出席を取り消す', exact: true })).toBeVisible();
    await showParticipantDetails();
    await page.getByRole('button', { name: '編集', exact: true }).click();
    await page.getByLabel('メモ', { exact: true }).fill('UI検証の編集済みメモ');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    assert.equal(db.prepare('SELECT notes FROM participants').get().notes, 'UI検証の編集済みメモ');
    if (page.viewportSize().width < 600) {
      await expect(page.getByRole('table')).toBeHidden();
      await expect(page.getByRole('heading', { name: 'UI検証専用の架空参加者', exact: true })).toBeVisible();
    }
    if(await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).isVisible())await page.getByRole('button',{name:'詳細を閉じる',exact:true}).click();
    const urlBefore=page.url(),dataBefore=db.prepare('SELECT * FROM participants ORDER BY id').all();
    await page.getByRole('button',{name:'参加者一覧へ移動',exact:true}).click();
    await expect(page.locator('#participant-list')).toBeFocused();assert.equal(page.url(),urlBefore);
    assert.deepEqual(db.prepare('SELECT * FROM participants ORDER BY id').all(),dataBefore);
    if(page.viewportSize().width>=1280)await expect(page.getByRole('table',{name:'参加者名簿一覧',exact:true}).getByRole('columnheader')).toHaveCount(5);
    await layout('参加者名簿');
    await showParticipantDetails();
    await expect(page.getByText('不足：¥1,200', { exact: true }).filter({ visible: true })).toBeVisible();
    await screenshot('participants');
  });
  await step('登録後の参加者人数を昼食の初期個数に反映',async()=>{
    await page.goto(`${base}/seminars/${eventId}/edit`);await expandEventForm();
    const food=page.getByRole('region',{name:'登録画面の昼食手配',exact:true});
    await food.getByRole('button',{name:'＋ 昼食手配を追加',exact:true}).click();
    const plan=food.getByRole('group',{name:'昼食手配 2',exact:true});
    await expect(plan.getByLabel('参加者のオーダー個数',{exact:true})).toHaveValue('1');
    await page.goto(`${base}/seminars/${eventId}/lunch`);
    await page.getByRole('button',{name:'＋ 昼食の手配を追加',exact:true}).click();
    const editor=page.getByRole('form',{name:'昼食の手配編集',exact:true});
    await expect(editor.getByLabel('参加者のオーダー個数',{exact:true})).toHaveValue('1');
    await editor.getByLabel('参加者のオーダー個数',{exact:true}).fill('3');
    await editor.getByRole('button',{name:'出席登録・参加者数を個数に反映',exact:true}).click();
    await expect(editor.getByLabel('参加者のオーダー個数',{exact:true})).toHaveValue('1');
    await editor.getByRole('button',{name:'キャンセル',exact:true}).click();
    await page.goto(`${base}/seminars/${eventId}/participants`);
    await showParticipantDetails();
    await expect(page.getByRole('button',{name:'領収書を発行',exact:true})).toBeVisible();
  });
  await step('領収書の表示・印刷用レイアウト', async () => {
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '領収書を発行', exact: true }).click();
    await expect(page.getByRole('link', { name: '領収書', exact: true }).last()).toBeVisible();
    const saved = db.prepare('SELECT * FROM participant_receipts').get();
    assert.equal(saved.amount, 8800);
    await showParticipantDetails();
    await page.getByRole('button', { name: '編集', exact: true }).click();
    await page.getByLabel('請求額（円）', { exact: true }).fill('12000');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    assert.equal(db.prepare('SELECT amount_due,paid_amount FROM participants WHERE id=?').get(saved.participant_id).amount_due,12000);
    assert.equal(db.prepare('SELECT paid_amount FROM participants WHERE id=?').get(saved.participant_id).paid_amount,8800);
    assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(saved.participant_id),saved);
    await showParticipantDetails();
    await expect(page.getByText('不足：¥3,200', { exact: true }).filter({ visible: true })).toBeVisible();
    for (const [amount, label] of [['8000', '過入金：¥800'], ['8800', '差額なし（¥0）'], ['0', '過入金：¥8,800'], ['', '差額：請求額未設定'], ['12000', '不足：¥3,200']]) {
      await showParticipantDetails();
    await page.getByRole('button', { name: '編集', exact: true }).click();
      await page.getByLabel('請求額（円）', { exact: true }).fill(amount);
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      await showParticipantDetails();
      await expect(page.getByText(label, { exact: true }).filter({ visible: true })).toBeVisible();
      assert.equal(db.prepare('SELECT paid_amount FROM participants WHERE id=?').get(saved.participant_id).paid_amount, 8800);
      assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(saved.participant_id), saved);
    }
    await layout('請求額と入金額の差額');
    await screenshot('participant-balance');
    const [receipt] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: '領収書', exact: true }).last().click()]);
    await expect(receipt.getByRole('heading', { name: /領.*収.*書/ })).toBeVisible();
    await receipt.clock.install({ time: new Date('2027-01-01T15:30:00Z') });
    await receipt.reload();
    const [year, month, day] = saved.issue_date.split('-').map(Number);
    await expect(receipt.getByText(`発行日：${year}年${month}月${day}日`, { exact: true })).toBeVisible();
    await expect(receipt.getByText('¥ 8,800 -', { exact: true })).toBeVisible();
    await expect(receipt.getByText('UI検証専用の架空参加者', { exact: true })).toBeVisible();
    await layout('領収書', receipt);
    await receipt.emulateMedia({ media: 'print' });
    await expect(receipt.getByRole('banner')).toBeHidden();
    await expect(receipt.getByRole('link', { name: 'ダッシュボード', exact: true })).toBeHidden();
    const pdfPath = join(output, `receipt-${page.viewportSize().width}.pdf`);
    await receipt.pdf({ path: pdfPath, preferCSSPageSize: true, printBackground: true });
    const metadata = execFileSync('pdfinfo', [pdfPath], { encoding: 'utf8' });
    assert.match(metadata, /Pages:\s+1\b/, 'one receipt per PDF page');
    await screenshot('receipt-print', receipt);
    await receipt.close();
  });
  await step('領収書の宛名訂正・原本保持・版別PDF・共有と競合',async()=>{
    const original=db.prepare('SELECT * FROM participant_receipts').get();
    const tables=['participants','participant_receipts','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','seminars'];
    const snapshot=()=>Object.fromEntries(tables.map(name=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]));
    const before=snapshot();
    const [receipt]=await Promise.all([context.waitForEvent('page'),page.getByRole('link',{name:'領収書',exact:true}).last().click()]);
    await expect(receipt.getByRole('heading',{name:/領.*収.*書/})).toBeVisible();
    await receipt.getByRole('button',{name:'宛名を編集',exact:true}).click();
    const editor=receipt.getByRole('dialog',{name:'領収書の宛名を編集',exact:true});
    const correctedName='【架空】宛名訂正テスト 御中';
    await editor.getByLabel('新しい宛名',{exact:true}).fill(correctedName);
    await editor.getByRole('button',{name:'宛名を訂正して保存',exact:true}).click();await expect(editor).toBeHidden();
    await expect(receipt.getByText(correctedName,{exact:true})).toBeVisible();
    await expect(receipt.getByText('¥ 8,800 -',{exact:true})).toBeVisible();
    await expect(receipt.getByText(`No.${original.receipt_number}`,{exact:true})).toBeVisible();
    await expect(receipt.getByText('宛名訂正 第1版を表示しています。 金額・発行日・領収書番号は原本のままです。',{exact:true})).toBeVisible();
    await layout('宛名訂正済みの領収書',receipt);await screenshot('receipt-corrected',receipt);
    // Printing guidance must not invoke Safari's native browser print dialog.
    await receipt.evaluate(()=>{window.__printCalls=0;window.print=()=>{window.__printCalls++;};});
    await receipt.getByText('印刷方法（Mac）',{exact:true}).click();
    await expect(receipt.getByText('「PDFを保存」を押します。',{exact:true})).toBeVisible();
    await expect(receipt.getByText('宛名と金額を確認し、プレビューで ⌘（command）＋P を押して印刷します。',{exact:true})).toBeVisible();
    assert.equal(await receipt.evaluate(()=>window.__printCalls),0);
    await expect(receipt.getByRole('link',{name:'参加者名簿に戻る',exact:true})).toHaveAttribute('href',`/seminars/${eventId}/participants`);
    await layout('Macの印刷方法',receipt);await screenshot('receipt-print-help',receipt);
    await receipt.getByText('印刷方法（Mac）',{exact:true}).click();
    let downloads=0;receipt.on('download',()=>downloads++);
    const [download]=await Promise.all([receipt.waitForEvent('download'),receipt.getByRole('link',{name:'PDFを保存',exact:true}).click()]);
    assert.match(download.suggestedFilename(),/-name-v1\.pdf$/);
    const pdfPath=join(output,`receipt-corrected-download-${page.viewportSize().width}.pdf`);await download.saveAs(pdfPath);
    const extracted=execFileSync('pdftotext',['-layout',pdfPath,'-'],{encoding:'utf8'}).replace(/\s+/g,'');
    assert.ok(extracted.includes(correctedName.replace(/\s+/g,'')));assert.ok(extracted.includes('宛名訂正第1版'));assert.ok(extracted.includes('8,800'));
    // Simulate the device's sharing API: no operating-system share or message is sent.
    await receipt.evaluate(()=>{
      window.__receiptShares=[];
      Object.defineProperty(navigator,'canShare',{configurable:true,value:data=>data.files?.[0]?.type==='application/pdf'});
      Object.defineProperty(navigator,'share',{configurable:true,value:async data=>{window.__receiptShares.push({name:data.files[0].name,type:data.files[0].type,size:data.files[0].size});}});
    });
    await receipt.getByRole('button',{name:'共有',exact:true}).click();
    await expect(receipt.getByRole('button',{name:'共有先を選ぶ',exact:true})).toBeVisible();
    assert.deepEqual(await receipt.evaluate(()=>window.__receiptShares),[]);
    await receipt.getByRole('button',{name:'共有先を選ぶ',exact:true}).click();
    const shares=await receipt.evaluate(()=>window.__receiptShares);assert.equal(shares.length,1);assert.match(shares[0].name,/-name-v1\.pdf$/);assert.equal(shares[0].type,'application/pdf');assert.ok(shares[0].size>10000);
    await receipt.evaluate(()=>Object.defineProperty(navigator,'share',{configurable:true,value:async()=>{throw new DOMException('cancelled','AbortError');}}));
    await receipt.getByRole('button',{name:'共有先を選ぶ',exact:true}).click();
    await expect(receipt.getByText('共有をキャンセルしました。',{exact:true})).toBeVisible();
    await receipt.getByRole('button',{name:'原本を見る',exact:true}).click();
    await expect(receipt.getByText(original.participant_name,{exact:true})).toBeVisible();
    await receipt.getByRole('button',{name:'最新の訂正版を見る',exact:true}).click();
    await receipt.evaluate(()=>{Object.defineProperty(navigator,'share',{configurable:true,value:undefined});Object.defineProperty(navigator,'canShare',{configurable:true,value:undefined});});
    const [fallback]=await Promise.all([receipt.waitForEvent('download'),receipt.getByRole('button',{name:'共有',exact:true}).click()]);
    assert.match(fallback.suggestedFilename(),/-name-v1\.pdf$/);
    await expect(receipt.getByText('PDFを保存しました。保存したファイルをメールやAirDropなどで共有できます。',{exact:true})).toBeVisible();
    const endpoint=`${base}/api/seminars/${eventId}/participants/${original.participant_id}/receipt`;
    await receipt.route(endpoint+'/pdf?revision=1',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'synthetic PDF failure'})}),{times:1});
    const previousDownloads=downloads;await receipt.getByRole('button',{name:'共有',exact:true}).click();
    await expect(receipt.getByText('領収書PDFを取得できませんでした。再読み込みしてお試しください。',{exact:true})).toBeVisible();assert.equal(downloads,previousDownloads);
    await receipt.getByRole('button',{name:'宛名を編集',exact:true}).click();
    await editor.getByLabel('新しい宛名',{exact:true}).fill('【架空】保存競合の入力');
    assert.equal((await receipt.request.post(endpoint+'/addressee',{headers:{Origin:base},data:{name:'【架空】別担当者の訂正',expected_revision:1}})).status(),200);
    await editor.getByRole('button',{name:'宛名を訂正して保存',exact:true}).click();
    await expect(editor.getByRole('alert')).toContainText('ほかの操作で宛名が訂正');await expect(editor.getByLabel('新しい宛名',{exact:true})).toHaveValue('【架空】保存競合の入力');
    await editor.getByRole('button',{name:'変更せず閉じる',exact:true}).click();await receipt.reload();
    await expect(receipt.getByText('【架空】別担当者の訂正',{exact:true})).toBeVisible();
    await receipt.getByText('宛名の訂正履歴（2件）',{exact:true}).click();
    const entries=receipt.getByRole('list',{name:'宛名の訂正履歴',exact:true}).getByRole('listitem');await expect(entries).toHaveCount(2);
    await entries.nth(1).getByRole('button',{name:'この版を見る',exact:true}).click();await expect(receipt.getByText(correctedName,{exact:true})).toBeVisible();
    await receipt.emulateMedia({media:'print'});
    await expect(receipt.getByRole('banner')).toBeHidden();
    const correctedPrint=join(output,`receipt-corrected-print-${page.viewportSize().width}.pdf`);await receipt.pdf({path:correctedPrint,preferCSSPageSize:true,printBackground:true});
    assert.match(execFileSync('pdfinfo',[correctedPrint],{encoding:'utf8'}),/Pages:\s+1\b/);
    await screenshot('receipt-corrected-print',receipt);await receipt.close();
    assert.deepEqual(snapshot(),before);assert.equal(db.prepare('SELECT count(*) n FROM participant_receipt_name_revisions WHERE receipt_id=?').get(original.id).n,2);
    const {event_dates_json,...originalFields}=original;
    assert.deepEqual(await (await page.request.get(endpoint)).json(),{...originalFields,event_dates:JSON.parse(event_dates_json)});
  });
  await step('領収書・名簿・共有PDFの読み込み待機を打ち切り安全に再操作',async()=>{
    const original=db.prepare('SELECT * FROM participant_receipts').get();
    const tables=['participants','participant_receipts','participant_receipt_name_revisions','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','seminars'];
    const snapshot=()=>Object.fromEntries(tables.map(name=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]));
    const before=snapshot();
    const endpoint=`${base}/api/seminars/${eventId}/participants/${original.participant_id}/receipt`;
    const receiptUrl=`${base}/seminars/${eventId}/participants/${original.participant_id}/receipt`;
    const rosterUrl=`${base}/seminars/${eventId}/participants`;
    async function stallRead(target,url,action,assertTimeout,recover){
      let release,intercept;
      const blocked=new Promise(resolve=>{release=resolve;});
      const entered=new Promise(resolve=>{intercept=resolve;});
      const handler=async route=>{intercept();await blocked;await route.abort().catch(()=>{});};
      await target.route(url,handler);
      try{
        await action();await entered;
        await target.clock.fastForward(21000);
        await assertTimeout();
      }finally{release();await target.unroute(url,handler);}
      await recover();
    }
    const receipt=await context.newPage();
    await receipt.clock.install();
    try{
      await stallRead(receipt,endpoint,()=>receipt.goto(receiptUrl),
        ()=>expect(receipt.getByRole('alert').filter({hasText:'領収書の読み込みに時間がかかっています'})).toBeVisible(),
        async()=>{await receipt.getByRole('button',{name:'再読み込み',exact:true}).click();await expect(receipt.getByText('【架空】別担当者の訂正',{exact:true})).toBeVisible();});
      await receipt.evaluate(()=>{Object.defineProperty(navigator,'share',{configurable:true,value:undefined});Object.defineProperty(navigator,'canShare',{configurable:true,value:undefined});});
      await stallRead(receipt,endpoint+'/pdf?revision=2',()=>receipt.getByRole('button',{name:'共有',exact:true}).click(),
        async()=>{await expect(receipt.getByRole('alert').filter({hasText:'PDFの準備に時間がかかっています'})).toBeVisible();await expect(receipt.getByRole('button',{name:'共有',exact:true})).toBeEnabled();},
        async()=>{const [download]=await Promise.all([receipt.waitForEvent('download'),receipt.getByRole('button',{name:'共有',exact:true}).click()]);assert.match(download.suggestedFilename(),/-name-v2\.pdf$/);});
      await receipt.getByRole('link',{name:'参加者名簿に戻る',exact:true}).click();
      await expect(receipt.getByRole('heading',{name:'参加者名簿',exact:true})).toBeVisible();
    }finally{await receipt.close();}
    const roster=await context.newPage();await roster.clock.install();
    try{
      await stallRead(roster,`${base}/api/seminars/${eventId}/participants`,()=>roster.goto(rosterUrl),
        ()=>expect(roster.getByRole('alert').filter({hasText:'参加者名簿の読み込みに時間がかかっています'})).toBeVisible(),
        async()=>{await roster.getByRole('button',{name:'再読み込み',exact:true}).click();await expect(roster.getByRole('heading',{name:'参加者名簿',exact:true})).toBeVisible();await expect(roster.getByRole('link',{name:'領収書',exact:true})).toBeVisible();});
    }finally{await roster.close();}
    assert.deepEqual(snapshot(),before,'read timeout, retry, download and navigation preserve all stored receipt revisions and financial data');
  });
  await step('請求・入金履歴の変更前後・変更者・読み取り専用表示', async () => {
    const participant = db.prepare('SELECT * FROM participants').get();
    const records = db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(participant.id);
    const receipt = db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(participant.id);
    await page.getByRole('link', { name: '履歴', exact: true }).click();
    await expect(page.getByRole('heading', { name: '請求・入金の変更履歴', exact: true })).toBeVisible();
    const cards = page.getByRole('list', { name: '請求・入金の履歴一覧' }).getByRole('listitem');
    await expect(cards).toHaveCount(records.length);
    await expect(cards.first()).toContainText('member@example.invalid');
    await expect(cards.first()).toContainText('変更前');
    await expect(cards.first()).toContainText('変更後');
    await expect(cards.first()).toContainText('未設定');
    await expect(cards.first()).toContainText('¥12,000');
    await expect(cards.first()).toContainText('¥8,800');
    await expect(cards.first()).toContainText('日本時間');
    await layout('参加者の請求・入金履歴');
    await screenshot('payment-history');
    await page.getByRole('link', { name: '参加者名簿に戻る', exact: true }).click();
    assert.deepEqual(db.prepare('SELECT * FROM participants').get(), participant);
    assert.deepEqual(db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(participant.id), records);
    assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(participant.id), receipt);
  });
  await step('定員の登録・編集・未設定・満席・超過と入金記録の保持', async () => {
    const participant = db.prepare('SELECT * FROM participants').get();
    const history = db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(participant.id);
    const receipt = db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(participant.id);
    const summary = page.getByRole('region', { name: '定員・申込人数', exact: true });
    await expect(summary.getByRole('status')).toHaveText('空きあり');
    await expect(summary.getByText('申込人数（名簿登録数）', { exact: true }).locator('..')).toContainText('1名');
    const added = await page.request.post(`${base}/api/seminars/${eventId}/participants`, { headers: { Origin: base }, data: { name: '架空の定員確認・未入金' } });
    assert.equal(added.status(), 201);
    const unpaid = await added.json();
    await page.reload();
    await expect(summary.getByRole('status')).toHaveText('満席');
    assert.equal((await page.request.delete(`${base}/api/seminars/${eventId}/participants/${unpaid.id}`, { headers: { Origin: base } })).status(), 200);
    await page.reload();
    await expect(summary.getByRole('status')).toHaveText('空きあり');
    await summary.getByRole('button', { name: '定員を編集', exact: true }).click();
    const editor = summary.getByRole('form', { name: '定員だけを編集', exact: true });
    const field = editor.getByLabel('イベント定員（人）', { exact: true });
    await expect(field).toHaveValue('2');
    await field.fill('3');
    await page.route(`${base}/api/seminars/${eventId}/capacity`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の定員保存エラー' }) }), { times: 1 });
    await editor.getByRole('button', { name: '定員を保存', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('検証用の定員保存エラー');
    await expect(field).toHaveValue('3');
    await editor.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(editor).toBeHidden();
    assert.equal(db.prepare('SELECT capacity FROM seminars WHERE id=?').get(eventId).capacity, 2);
    await summary.getByRole('button', { name: '定員を編集', exact: true }).click();
    await expect(field).toHaveValue('2');
    await field.fill('-1');
    await editor.getByRole('button', { name: '定員を保存', exact: true }).click();
    assert.equal(db.prepare('SELECT capacity FROM seminars WHERE id=?').get(eventId).capacity, 2);
    await field.fill('1');
    await editor.getByRole('button', { name: '定員を保存', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(summary.getByRole('status')).toHaveText('満席');
    await expect(summary.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('0名');
    await layout('定員と残席'); await screenshot('event-capacity');
    for (const [capacity, label] of [[0, '定員超過'], [null, '定員未設定'], [2, '空きあり']]) {
      await summary.getByRole('button', { name: '定員を編集', exact: true }).click();
      await field.fill(capacity === null ? '' : String(capacity));
      await editor.getByRole('button', { name: '定員を保存', exact: true }).click();
      await expect(editor).toBeHidden();
      await expect(summary.getByRole('status')).toHaveText(label);
      if (capacity === 0) await expect(summary).toContainText('定員を1名超過');
      if (capacity === null) await expect(summary.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('未設定');
    }
    assert.deepEqual(db.prepare('SELECT * FROM participants').get(), participant);
    assert.deepEqual(db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(participant.id), history);
    assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(participant.id), receipt);
  });
  await step('受付状態だけの保存・旧申込の未設定・競合と入金記録の保持', async () => {
    const person = db.prepare('SELECT * FROM participants').get();
    const history = db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(person.id);
    const receipt = db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(person.id);
    const mail = db.prepare('SELECT * FROM participant_mail_outbox ORDER BY id').all();
    // Exercise the same unknown initial state that an existing Mac registration has after upgrade.
    db.prepare('DELETE FROM participant_reception_history WHERE participant_id=?').run(person.id);
    db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(person.id);
    await page.reload();
    const row = page.viewportSize().width < 1280
      ? page.locator('[aria-label="参加者カード一覧"] article').filter({ has: page.getByRole('heading', { name: person.name, exact: true }) })
      : page.getByRole('row').filter({ has: page.getByText(person.name, { exact: true }) });
    await expect(row.locator('[data-reception-status]')).toHaveText('受付状態：未設定（既存の申込）');
    await expectReceptionCounts([0,0,0,1]);
    await showParticipantDetails(person.name);
    await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('link',{name:'受付履歴',exact:true}).click();
    await expect(page.getByRole('heading',{name:'受付状態の変更履歴',exact:true})).toBeVisible();
    await expect(page.getByText('保存されている受付履歴はありません。',{exact:true})).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM participant_reception_history').get().n,0);
    await page.getByRole('link',{name:'参加者名簿に戻る',exact:true}).click();
    await expect(row.locator('[data-reception-status]')).toHaveText('受付状態：未設定（既存の申込）');
    const originalAppearance = await expectReceptionAppearance(row, null);
    const seats = page.getByRole('region', { name: '定員・申込人数', exact: true });
    await expect(seats.getByRole('status')).toHaveText('受付状態の確認が必要');
    await expect(seats.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('要確認');
    await row.getByRole('button', { name: '受付状態を変更', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '受付状態を変更', exact: true });
    const field = editor.getByLabel('変更後の受付状態', { exact: true });
    await expect(field).toHaveValue('');
    await field.selectOption('confirmed');
    const path = `${base}/api/seminars/${eventId}/participants/${person.id}/reception`;
    await page.route(path, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の受付保存エラー' }) }), { times: 1 });
    await editor.getByRole('button', { name: '受付状態を保存', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('検証用の受付保存エラー');
    await expectReceptionCounts([0,0,0,1]);
    await expect(seats.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('要確認');
    await expect(field).toHaveValue('confirmed');
    assert.equal(db.prepare('SELECT count(*) n FROM participant_reception').get().n, 0);
    await editor.getByRole('button', { name: '変更せず閉じる', exact: true }).click();
    await expect(editor).toBeHidden();
    await row.getByRole('button', { name: '受付状態を変更', exact: true }).click();
    await expect(field).toHaveValue('');
    await field.selectOption('confirmed');
    await layout('受付状態の編集'); await screenshot('reception-editor');
    await editor.getByRole('button', { name: '受付状態を保存', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(row.locator('[data-reception-status]')).toHaveText('受付状態：受付確定');
    await expectReceptionCounts([0,1,0,0]);
    await expect(seats.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('1名');
    await page.reload();
    await expect(row.locator('[data-reception-status]')).toHaveText('受付状態：受付確定');
    await expectReceptionCounts([0,1,0,0]);
    await row.getByRole('button', { name: '受付状態を変更', exact: true }).click();
    await field.selectOption('cancelled');
    assert.equal((await page.request.patch(path, { headers: { Origin: base }, data: { status: 'pending', expected_revision: 1 } })).status(), 200);
    await editor.getByRole('button', { name: '受付状態を保存', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('ほかの操作で受付状態が変更されています');
    await expect(field).toHaveValue('cancelled');
    await editor.getByRole('button', { name: '変更せず閉じる', exact: true }).click();
    await page.reload();
    await expect(row.locator('[data-reception-status]')).toHaveText('受付状態：受付確認待ち');
    await expectReceptionCounts([1,0,0,0]);
    await expect(seats.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('1名');
    await expect(seats).toContainText('確認待ちの仮確保1名');
    await row.getByRole('button', { name: '受付状態を変更', exact: true }).click();
    await field.selectOption('cancelled');
    await editor.getByRole('button', { name: '受付状態を保存', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(seats.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('2名');
    await page.reload();
    await expect(row.locator('[data-reception-status]')).toHaveText('受付状態：キャンセル');
    await expectReceptionCounts([0,0,1,0]);
    const cancelledAppearance = await expectReceptionAppearance(row, 'cancelled');
    assert.notEqual(cancelledAppearance.surface, originalAppearance.surface, 'cancelled row/card has a separate gray background');
    await expect(row.getByRole('link', { name: '領収書', exact: true })).toBeVisible();
    const summary = page.getByRole('region', { name: '定員・申込人数', exact: true });
    await expect(summary.getByText('申込人数（名簿登録数）', { exact: true }).locator('..')).toContainText('1名');
    await expect(summary.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('2名');
    assert.deepEqual(db.prepare('SELECT * FROM participants').get(), person);
    assert.deepEqual(db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(person.id), history);
    assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(person.id), receipt);
    assert.deepEqual(db.prepare('SELECT * FROM participant_mail_outbox ORDER BY id').all(), mail);
    assert.deepEqual(db.prepare('SELECT before_status,after_status FROM participant_reception_history WHERE participant_id=? ORDER BY revision').all(person.id), [{before_status:null,after_status:'confirmed'},{before_status:'confirmed',after_status:'pending'},{before_status:'pending',after_status:'cancelled'}]);
    for (const status of ['pending','confirmed','cancelled']) {
      await row.getByRole('button', { name: '受付状態を変更', exact: true }).click();
      await field.selectOption(status);
      await editor.getByRole('button', { name: '受付状態を保存', exact: true }).click();
      await expect(editor).toBeHidden();
      await expectReceptionAppearance(row, status);
      await expectReceptionCounts(status === 'pending' ? [1,0,0,0] : status === 'confirmed' ? [0,1,0,0] : [0,0,1,0]);
    }
    assert.deepEqual(db.prepare('SELECT * FROM participants').get(), person);
    assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(person.id), receipt);
    assert.deepEqual(db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(person.id), history);
    assert.deepEqual(db.prepare('SELECT * FROM participant_mail_outbox ORDER BY id').all(), mail);
    await layout('受付状態の保存後'); await screenshot('reception-saved');
  });
  await step('受付履歴の前後・変更者・日本時間と読み取り専用の画面', async () => {
    const person=db.prepare('SELECT * FROM participants').get();
    const tables=['participants','participant_reception','participant_reception_history','participant_payment_history','participant_receipts','participant_waitlist_entries','event_waitlist_settings','participant_mail_outbox','seminars','calendar_dirty_events'];
    const snapshot=()=>Object.fromEntries(tables.map(name=>[name,db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
    const before=snapshot(),entries=db.prepare('SELECT * FROM participant_reception_history WHERE participant_id=? ORDER BY revision DESC').all(person.id);
    const mutations=[],listener=request=>{if(['POST','PATCH','DELETE'].includes(request.method()))mutations.push(request.url());};page.on('request',listener);
    await showParticipantDetails(person.name);
    await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('link',{name:'受付履歴',exact:true}).click();
    await expect(page.getByRole('heading',{name:'受付状態の変更履歴',exact:true})).toBeVisible();
    await expect(page.getByText(person.name,{exact:true})).toBeVisible();
    const cards=page.getByRole('list',{name:'受付状態の履歴一覧',exact:true}).getByRole('listitem');
    await expect(cards).toHaveCount(entries.length);
    const first=cards.first();
    await expect(first).toContainText(`受付状態の記録 #${entries[0].revision}`);
    await expect(first.getByText('変更前',{exact:true}).locator('..')).toContainText('受付確定');
    await expect(first.getByText('変更後',{exact:true}).locator('..')).toContainText('キャンセル');
    await expect(first).toContainText('member@example.invalid');
    const date=new Date(entries[0].changed_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
    await expect(first.locator('time')).toHaveText(date);
    await expect(cards.last().getByText('変更前',{exact:true}).locator('..')).toContainText('記録なし');
    await expect(page.getByRole('button',{name:/保存|削除|変更/})).toHaveCount(0);
    await layout('受付状態の変更履歴');await screenshot('reception-history');
    await page.reload();await expect(cards).toHaveCount(entries.length);
    await page.getByRole('link',{name:'参加者名簿に戻る',exact:true}).click();
    await expect(page.getByRole('heading',{name:'参加者名簿',exact:true})).toBeVisible();
    page.off('request',listener);assert.deepEqual(mutations,[]);assert.deepEqual(snapshot(),before);
    await page.goto(`${base}/seminars/${eventId}/participants/${person.id}/reception-history?before=bad`);
    await expect(page.getByText('履歴の指定が不正です。参加者名簿から開き直してください。',{exact:true})).toBeVisible();
    await page.getByRole('link',{name:'参加者名簿に戻る',exact:true}).click();
    await expect(page.getByRole('heading',{name:'参加者名簿',exact:true})).toBeVisible();
  });
  await step('受付状態別人数の混在・別イベント除外・追加と削除の反映', async () => {
    const participantsPath = `${base}/api/seminars/${eventId}/participants`;
    assert.equal((await page.request.patch(`${base}/api/seminars/${eventId}/capacity`, { headers: { Origin: base }, data: { capacity: 5 } })).status(), 200);
    const people = [];
    for (const name of ['架空の確認待ち人数','架空の確定人数','架空の未設定人数']) {
      const response = await page.request.post(participantsPath, { headers: { Origin: base }, data: { name } });
      assert.equal(response.status(), 201); people.push(await response.json());
    }
    assert.equal((await page.request.patch(`${participantsPath}/${people[1].id}/reception`, { headers: { Origin: base }, data: { status: 'confirmed', expected_revision: 1 } })).status(), 200);
    db.prepare('DELETE FROM participant_reception_history WHERE participant_id=?').run(people[2].id);
    db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(people[2].id);
    const otherResponse = await page.request.post(`${base}/api/seminars`, { headers: { Origin: base }, data: { name: '架空の人数集計対象外イベント', occurrence_type: 'SINGLE', dates: ['2027-03-01'] } });
    assert.equal(otherResponse.status(), 201); const other = await otherResponse.json();
    assert.equal((await page.request.post(`${base}/api/seminars/${other.id}/participants`, { headers: { Origin: base }, data: { name: '架空の集計対象外の申込' } })).status(), 201);
    assert.equal((await page.request.patch(`${base}/api/seminars/${eventId}/capacity`, { headers: { Origin: base }, data: { capacity: 2 } })).status(), 200);
    const before = ['participants','participant_reception','participant_reception_history','participant_payment_history','participant_receipts','participant_mail_outbox'].map(table => db.prepare(`SELECT * FROM ${table}`).all());
    await page.reload();
    await expectReceptionCounts([1,1,1,1]);
    const visibleRows = page.viewportSize().width < 1280 ? page.locator('[aria-label="参加者カード一覧"] article') : page.locator('tbody tr');
    const badgeColors = [];
    for (const row of await visibleRows.all()) {
      const status = await row.getAttribute('data-reception');
      badgeColors.push((await expectReceptionAppearance(row, status === 'unset' ? null : status)).badge);
    }
    assert.equal(new Set(badgeColors).size,4,'four reception states have distinct badge backgrounds');
    await layout('受付状態別の人数'); await screenshot('reception-counts');
    assert.deepEqual(['participants','participant_reception','participant_reception_history','participant_payment_history','participant_receipts','participant_mail_outbox'].map(table => db.prepare(`SELECT * FROM ${table}`).all()), before);
    const capacity = page.getByRole('region', { name: '定員・申込人数', exact: true });
    await expect(capacity.getByText('申込人数（名簿登録数）', { exact: true }).locator('..')).toContainText('4名');
    await expect(capacity.getByRole('status')).toHaveText('受付状態の確認が必要');
    await expect(capacity.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('要確認');
    const legacyRow = page.viewportSize().width < 1280
      ? page.locator('[aria-label="参加者カード一覧"] article').filter({ has: page.getByRole('heading', { name: people[2].name, exact: true }) })
      : page.getByRole('row').filter({ has: page.getByText(people[2].name, { exact: true }) });
    await legacyRow.getByRole('button', { name: '受付状態を変更', exact: true }).click();
    const receptionEditor = page.getByRole('dialog', { name: '受付状態を変更', exact: true });
    await receptionEditor.getByLabel('変更後の受付状態', { exact: true }).selectOption('cancelled');
    await receptionEditor.getByRole('button', { name: '受付状態を保存', exact: true }).click();
    await expect(receptionEditor).toBeHidden();
    await expectReceptionCounts([1,1,2,0]);
    await expect(capacity.getByRole('status')).toHaveText('満席');
    await expect(capacity.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('0名');
    await page.reload();
    await expect(capacity.getByRole('status')).toHaveText('満席');
    for (const [index,person] of people.entries()) {
      await showParticipantDetails(person.name);
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('button', { name: '削除', exact: true }).click();
      await expect(page.getByRole('dialog',{name:'参加者の詳細',exact:true})).toHaveCount(0);
      await expectReceptionCounts([[0,1,2,0],[0,0,2,0],[0,0,1,0]][index]);
      await expect(capacity.getByText('残席（参考）', { exact: true }).locator('..')).toContainText(`${index === 0 ? 1 : 2}名`);
    }
    assert.equal((await page.request.delete(`${base}/api/seminars/${other.id}`, { headers: { Origin: base } })).status(), 200);
  });
  await step('満席時の登録・キャンセル復帰の拒否と空席後の再保存', async () => {
    const person = db.prepare('SELECT * FROM participants').get();
    const history = db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(person.id);
    const receipt = db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(person.id);
    const capacity = page.getByRole('region', { name: '定員・申込人数', exact: true });
    await capacity.getByRole('button', { name: '定員を編集', exact: true }).click();
    const capacityEditor = capacity.getByRole('form', { name: '定員だけを編集', exact: true });
    await capacityEditor.getByLabel('イベント定員（人）', { exact: true }).fill('1');
    await capacityEditor.getByRole('button', { name: '定員を保存', exact: true }).click();
    await expect(capacityEditor).toBeHidden();
    await page.getByRole('button', { name: '＋ 参加者を追加', exact: true }).click();
    const added = page.getByRole('dialog', { name: '参加者を追加', exact: true });
    await added.getByLabel('氏名', { exact: false }).fill('架空の最後の席');
    await added.getByRole('button', { name: '保存', exact: true }).click();
    await expect(added).toBeHidden();
    await expect(capacity.getByRole('status')).toHaveText('満席');
    const next = db.prepare('SELECT * FROM participants WHERE name=?').get('架空の最後の席');
    await page.getByRole('button', { name: '＋ 参加者を追加', exact: true }).click();
    await added.getByLabel('氏名', { exact: false }).fill('架空の満席時の登録');
    await added.getByRole('button', { name: '保存', exact: true }).click();
    await expect(added.getByRole('alert')).toContainText('定員に達している');
    await expect(added.getByLabel('氏名', { exact: false })).toHaveValue('架空の満席時の登録');
    assert.equal(db.prepare('SELECT count(*) n FROM participants').get().n,2);
    await added.getByRole('button', { name: 'キャンセル', exact: true }).click();
    const rowFor = name => page.viewportSize().width < 1280
      ? page.locator('[aria-label="参加者カード一覧"] article').filter({ has: page.getByRole('heading', { name, exact: true }) })
      : page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
    const original = rowFor(person.name);
    await original.getByRole('button', { name: '受付状態を変更', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '受付状態を変更', exact: true });
    await editor.getByLabel('変更後の受付状態', { exact: true }).selectOption('confirmed');
    await editor.getByRole('button', { name: '受付状態を保存', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('定員に達している');
    await expect(editor.getByLabel('変更後の受付状態', { exact: true })).toHaveValue('confirmed');
    await layout('定員による保存拒否'); await screenshot('capacity-guard');
    await editor.getByRole('button', { name: '変更せず閉じる', exact: true }).click();
    await expect(original.locator('[data-reception-status]')).toHaveText('受付状態：キャンセル');
    await rowFor(next.name).getByRole('button', { name: '受付状態を変更', exact: true }).click();
    await editor.getByLabel('変更後の受付状態', { exact: true }).selectOption('cancelled');
    await editor.getByRole('button', { name: '受付状態を保存', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(capacity.getByText('残席（参考）', { exact: true }).locator('..')).toContainText('1名');
    await original.getByRole('button', { name: '受付状態を変更', exact: true }).click();
    await editor.getByLabel('変更後の受付状態', { exact: true }).selectOption('confirmed');
    await editor.getByRole('button', { name: '受付状態を保存', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(original.locator('[data-reception-status]')).toHaveText('受付状態：受付確定');
    page.once('dialog', dialog => dialog.accept());
    await showParticipantDetails(next.name);
    await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('button', { name: '削除', exact: true }).click();
      await expect(page.getByRole('dialog',{name:'参加者の詳細',exact:true})).toHaveCount(0);
    await expectReceptionCounts([0,1,0,0]);
    await page.reload();
    await expect(capacity.getByRole('status')).toHaveText('満席');
    assert.deepEqual(db.prepare('SELECT * FROM participants').get(), person);
    assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(person.id), receipt);
    assert.deepEqual(db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(person.id), history);
  });
  await step('キャンセル待ち設定・満席の明示登録・手動繰り上げと再待機の順番', async () => {
    const person = db.prepare('SELECT * FROM participants').get();
    const receipt = db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(person.id);
    const history = db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(person.id);
    const mail = db.prepare('SELECT * FROM participant_mail_outbox ORDER BY id').all();
    const panel = page.getByRole('region', { name: 'キャンセル待ち管理', exact: true });
    await panel.getByRole('button', { name: 'キャンセル待ちを有効にする', exact: true }).click();
    await expect(panel.getByText(/このイベントのキャンセル待ち：有効/)).toBeVisible();
    const names=['架空の待機先頭A','架空の待機次候補B'];
    for(const name of names) {
      await page.getByRole('button', { name: '＋ 参加者を追加', exact: true }).click();
      const form=page.getByRole('dialog', { name: '参加者を追加', exact: true });
      await form.getByLabel('登録先', { exact: true }).selectOption('waitlisted');
      await form.getByLabel('氏名', { exact: false }).fill(name);
      await form.getByRole('button', { name: '保存', exact: true }).click();
      await expect(form).toBeHidden();
    }
    await expectReceptionCounts([0,1,0,0,2]);
    const order=panel.getByRole('list', { name: 'キャンセル待ちの順番', exact: true });
    await expect(order.getByRole('listitem')).toHaveCount(2);
    await expect(order.getByRole('listitem').first()).toContainText(names[0]);
    await expect(panel.getByRole('button', { name: 'キャンセル待ちを無効にする', exact: true })).toBeDisabled();
    page.once('dialog', dialog=>dialog.accept());
    await panel.getByRole('button', { name: '先頭候補を受付確定へ繰り上げ', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText('定員に達している');
    const rowFor=name=>page.viewportSize().width<1280
      ? page.locator('[aria-label="参加者カード一覧"] article').filter({has:page.getByRole('heading',{name,exact:true})})
      : page.getByRole('row').filter({has:page.getByText(name,{exact:true})});
    await expectReceptionAppearance(rowFor(names[0]),'waitlisted');
    await rowFor(names[1]).getByRole('button',{name:'受付状態を変更',exact:true}).click();
    const editor=page.getByRole('dialog',{name:'受付状態を変更',exact:true});
    await editor.getByLabel('変更後の受付状態',{exact:true}).selectOption('confirmed');
    await editor.getByRole('button',{name:'受付状態を保存',exact:true}).click();
    await expect(editor.getByRole('alert')).toContainText('先頭候補');
    await editor.getByRole('button',{name:'変更せず閉じる',exact:true}).click();
    async function change(name,status) {
      await rowFor(name).getByRole('button',{name:'受付状態を変更',exact:true}).click();
      await editor.getByLabel('変更後の受付状態',{exact:true}).selectOption(status);
      await editor.getByRole('button',{name:'受付状態を保存',exact:true}).click();
      await expect(editor).toBeHidden();
    }
    await change(person.name,'cancelled');
    await expectReceptionCounts([0,0,1,0,2]);
    await expect(order.getByRole('listitem').first()).toContainText(names[0]);
    page.once('dialog',dialog=>dialog.dismiss());
    await panel.getByRole('button',{name:'先頭候補を受付確定へ繰り上げ',exact:true}).click();
    await expectReceptionCounts([0,0,1,0,2]);
    await layout('キャンセル待ちと先頭候補');await screenshot('waitlist');
    page.once('dialog',dialog=>dialog.accept());
    await panel.getByRole('button',{name:'先頭候補を受付確定へ繰り上げ',exact:true}).click();
    await expectReceptionCounts([0,1,1,0,1]);
    await expect(order.getByRole('listitem').first()).toContainText(names[1]);
    await showParticipantDetails(names[0]);
    await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('link',{name:'受付履歴',exact:true}).click();
    const promoted=page.getByRole('list',{name:'受付状態の履歴一覧',exact:true}).getByRole('listitem').first();
    await expect(promoted.getByText('変更前',{exact:true}).locator('..')).toContainText('キャンセル待ち');
    await expect(promoted.getByText('変更後',{exact:true}).locator('..')).toContainText('受付確定');
    await page.getByRole('link',{name:'参加者名簿に戻る',exact:true}).click();
    await expect(page.getByRole('heading',{name:'参加者名簿',exact:true})).toBeVisible();
    await page.reload();
    await expectReceptionCounts([0,1,1,0,1]);
    await change(names[0],'cancelled');
    await change(names[0],'waitlisted');
    await expect(order.getByRole('listitem')).toHaveCount(2);
    await expect(order.getByRole('listitem').first()).toContainText(names[1]);
    await expect(order.getByRole('listitem').nth(1)).toContainText(names[0]);
    await change(names[0],'cancelled');await change(names[1],'cancelled');
    await expect(panel.getByText('キャンセル待ちの参加者はいません。',{exact:true})).toBeVisible();
    await panel.getByRole('button',{name:'キャンセル待ちを無効にする',exact:true}).click();
    await expect(panel.getByText(/このイベントのキャンセル待ち：無効/)).toBeVisible();
    await change(person.name,'confirmed');
    for(const name of names) {
      page.once('dialog',dialog=>dialog.accept());
      await showParticipantDetails(name);
      await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('button',{name:'削除',exact:true}).click();
      await expect(page.getByRole('dialog',{name:'参加者の詳細',exact:true})).toHaveCount(0);
    }
    await expectReceptionCounts([0,1,0,0,0]);
    assert.deepEqual(db.prepare('SELECT * FROM participants').get(),person);
    assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(person.id),receipt);
    assert.deepEqual(db.prepare('SELECT * FROM participant_payment_history WHERE participant_id=? ORDER BY id').all(person.id),history);
    assert.deepEqual(db.prepare('SELECT * FROM participant_mail_outbox ORDER BY id').all(),mail);
  });
  await step('参加者の並べ替え・絞り込み・再読込と待機順・記録保持', async () => {
    const original=db.prepare('SELECT * FROM participants').get();
    const capacity=db.prepare('SELECT capacity FROM seminars WHERE id=?').get(eventId).capacity;
    const headers={Origin:base},endpoint=`${base}/api/seminars/${eventId}`;
    assert.equal((await page.request.patch(`${endpoint}/capacity`,{headers,data:{capacity:null}})).status(),200);
    const added=[];
    async function add(name,initial_reception='pending',attended=false) {
      const response=await page.request.post(`${endpoint}/participants`,{headers,data:{name,initial_reception,attended}});
      assert.equal(response.status(),201,await response.text());
      const person=await response.json();added.push(person);return person;
    }
    async function state(person,status) {
      const response=await page.request.patch(`${endpoint}/participants/${person.id}/reception`,{headers,data:{status,expected_revision:person.reception_revision}});
      assert.equal(response.status(),200,await response.text());
    }
    async function setting(enabled) {
      const current=await (await page.request.get(`${endpoint}/waitlist`)).json();
      assert.equal((await page.request.patch(`${endpoint}/waitlist`,{headers,data:{enabled,expected_revision:current.revision}})).status(),200);
    }
    const pending=await add('架空Z・確認待ち');
    const cancelled=await add('架空A・キャンセル');await state(cancelled,'cancelled');
    const unknown=await add('架空B・旧申込');
    const confirmed=await add('架空C・受付確定','pending',true);await state(confirmed,'confirmed');
    // Historical states are constructed only in the disposable synthetic database.
    db.prepare("UPDATE participants SET payment_status='paid',paid_amount=NULL,payment_confirmed_at=NULL WHERE id=?").run(cancelled.id);
    db.prepare('DELETE FROM participant_reception_history WHERE participant_id=?').run(unknown.id);
    db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(unknown.id);
    await setting(true);
    const first=await add('架空Y・待機先頭','waitlisted');
    const second=await add('架空D・待機次候補','waitlisted');
    await page.reload();await expectReceptionCounts([1,2,1,1,2]);
    const controls=page.getByRole('region',{name:'参加者一覧の並べ替え',exact:true});
    const field=controls.getByLabel('並べ替え項目',{exact:true}),direction=controls.getByLabel('並びの向き',{exact:true});
    const names=page.viewportSize().width<1280?page.locator('[aria-label="参加者カード一覧"] article h3'):page.getByRole('table',{name:'参加者名簿一覧',exact:true}).locator('tbody tr > td:first-child > div:first-child');
    const checks=[
      ['registered',[original,pending,cancelled,unknown,confirmed,first,second],[second,first,confirmed,unknown,cancelled,pending,original]],
      ['reception',[pending,original,confirmed,first,second,cancelled,unknown],[unknown,cancelled,first,second,original,confirmed,pending]],
      ['payment',[pending,unknown,confirmed,first,second,cancelled,original],[original,cancelled,pending,unknown,confirmed,first,second]],
      ['attendance',[pending,cancelled,unknown,first,second,original,confirmed],[original,confirmed,pending,cancelled,unknown,first,second]],
      ['combined',[pending,confirmed,original,first,second,cancelled,unknown],[unknown,cancelled,first,second,original,confirmed,pending]],
    ];
    const tables=['participants','participant_reception','participant_reception_history','participant_payment_history','participant_receipts','participant_waitlist_entries','event_waitlist_settings','event_waitlist_settings_history','participant_mail_outbox','seminars','calendar_dirty_events'];
    const snapshot=()=>Object.fromEntries(tables.map(table=>[table,db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
    const before=snapshot(),mutations=[];
    const listener=request=>{if(['POST','PATCH','DELETE'].includes(request.method()))mutations.push(request.url());};
    page.on('request',listener);
    for(const [value,asc,desc] of checks) {
      await field.selectOption(value);
      await direction.selectOption('asc');await expect(names).toHaveText(asc.map(p=>p.name));
      await direction.selectOption('desc');await expect(names).toHaveText(desc.map(p=>p.name));
    }
    await field.selectOption('combined');await direction.selectOption('asc');
    await page.reload();await expect(field).toHaveValue('combined');
    await expect(names).toHaveText(checks[4][1].map(p=>p.name));
    const queue=page.getByRole('list',{name:'キャンセル待ちの順番',exact:true});
    await expect(queue.getByRole('listitem').first()).toContainText(first.name);
    await expect(queue.getByRole('listitem').nth(1)).toContainText(second.name);
    await expectReceptionCounts([1,2,1,1,2]);
    await layout('参加者の並べ替え');await screenshot('participant-sorting');
    await controls.getByRole('button',{name:'登録順に戻す',exact:true}).click();
    await expect(field).toHaveValue('registered');await expect(direction).toHaveValue('asc');
    await expect(names).toHaveText(checks[0][1].map(p=>p.name));
    const filters=page.getByRole('region',{name:'参加者の絞り込み',exact:true});
    const receptionFilter=filters.getByLabel('受付状態で絞り込み',{exact:true});
    const paymentFilter=filters.getByLabel('入金状態で絞り込み',{exact:true});
    const attendanceFilter=filters.getByLabel('出席状況で絞り込み',{exact:true});
    const clear=filters.getByRole('button',{name:'絞り込みを解除',exact:true});
    const count=filters.locator('p[aria-live="polite"]');
    const capacityPanel=page.getByRole('region',{name:'定員・申込人数',exact:true});
    const fullCapacityText=await capacityPanel.innerText();
    for(const select of [receptionFilter,paymentFilter,attendanceFilter])await expect(select).toHaveValue('all');
    async function visiblePeople(people) {
      await expect(names).toHaveText(people.map(p=>p.name));
      await expect(count).toHaveText(`該当：${people.length}名 ／ 名簿全体：7名`);
    }
    await visiblePeople(checks[0][1]);
    for(const [select,groups] of [
      [receptionFilter,[['pending',[pending]],['confirmed',[original,confirmed]],['waitlisted',[first,second]],['cancelled',[cancelled]],['unset',[unknown]]]],
      [paymentFilter,[['unpaid',[pending,unknown,confirmed,first,second]],['pending',[cancelled]],['paid',[original]]]],
      [attendanceFilter,[['unconfirmed',[pending,cancelled,unknown,first,second]],['attended',[original,confirmed]]]],
    ]) {
      for(const [value,people] of groups){await select.selectOption(value);await visiblePeople(people);}
      await select.selectOption('all');
    }
    // AND semantics, including three conditions and a zero-result combination.
    await receptionFilter.selectOption('confirmed');await paymentFilter.selectOption('unpaid');
    await visiblePeople([confirmed]);await attendanceFilter.selectOption('attended');await visiblePeople([confirmed]);
    await attendanceFilter.selectOption('unconfirmed');await visiblePeople([]);
    await expect(page.getByText('条件に一致する参加者はいません',{exact:true})).toBeVisible();
    await expect(page.getByText('参加者がまだいません',{exact:true})).toBeHidden();
    await expectReceptionCounts([1,2,1,1,2]);
    assert.equal(await capacityPanel.innerText(),fullCapacityText);
    await expect(page.getByText('参加者総数',{exact:true}).locator('..')).toContainText('7名');
    await expect(page.getByText('入金合計',{exact:true}).locator('..')).toContainText('¥8,800');
    await expect(queue.getByRole('listitem').first()).toContainText(first.name);
    await expect(queue.getByRole('listitem').nth(1)).toContainText(second.name);
    await layout('参加者の絞り込み・該当なし');await screenshot('participant-filter-empty');
    await clear.click();await visiblePeople(checks[0][1]);
    await paymentFilter.selectOption('unpaid');await field.selectOption('reception');
    await visiblePeople([pending,confirmed,first,second,unknown]);
    await direction.selectOption('desc');await visiblePeople([unknown,first,second,confirmed,pending]);
    await clear.click();await expect(field).toHaveValue('reception');await expect(direction).toHaveValue('desc');
    await visiblePeople(checks[1][2]);
    // The existing sorting reset changes only sorting, never active filters.
    await paymentFilter.selectOption('unpaid');
    await controls.getByRole('button',{name:'登録順に戻す',exact:true}).click();
    await expect(paymentFilter).toHaveValue('unpaid');await visiblePeople([pending,unknown,confirmed,first,second]);
    // Default filters return on reload while the original sort preference persists.
    await field.selectOption('combined');await direction.selectOption('desc');
    await page.reload();
    for(const select of [receptionFilter,paymentFilter,attendanceFilter])await expect(select).toHaveValue('all');
    await expect(field).toHaveValue('combined');await expect(direction).toHaveValue('desc');
    await visiblePeople(checks[4][2]);
    await paymentFilter.selectOption('unpaid');await receptionFilter.selectOption('waitlisted');
    await visiblePeople([first,second]);
    await layout('参加者の絞り込み');await screenshot('participant-filtering');
    await clear.click();await controls.getByRole('button',{name:'登録順に戻す',exact:true}).click();
    if(page.viewportSize().width===1280){
      const viewport=page.viewportSize();
      try{for(const width of [768,1024,1280]){
        await page.setViewportSize({width,height:900});
        await layout('参加者名簿の幅 '+width);
        await expect(page.getByRole('table',{name:'参加者名簿一覧',exact:true}))[width>=1280?'toBeVisible':'toBeHidden']();
        const visibleRecords=width>=1280?page.getByRole('table',{name:'参加者名簿一覧',exact:true}).locator('tbody tr'):page.locator('[aria-label="参加者カード一覧"] article');
        await expect(visibleRecords).toHaveCount(7);
        for(const button of await visibleRecords.first().getByRole('button').all()){
          const bounds=await button.boundingBox();assert.ok(bounds&&bounds.height>=43, 'roster action touch target');
        }
      }}finally{await page.setViewportSize(viewport);}
    }
    page.off('request',listener);assert.deepEqual(mutations,[]);assert.deepEqual(snapshot(),before);
    // An action in the filtered list must target the right ID and remove a newly nonmatching row.
    await attendanceFilter.selectOption('unconfirmed');
    await field.selectOption('attendance');
    const row=page.viewportSize().width<1280?page.locator('[aria-label="参加者カード一覧"] article').filter({has:page.getByRole('heading',{name:pending.name,exact:true})}):page.getByRole('row').filter({has:page.getByText(pending.name,{exact:true})});
    await row.getByRole('button',{name:'出席にする',exact:true}).click();
    await visiblePeople([cancelled,unknown,first,second]);
    assert.equal(db.prepare('SELECT attended FROM participants WHERE id=?').get(pending.id).attended,1);
    assert.deepEqual(db.prepare('SELECT * FROM participants WHERE id=?').get(original.id),original);
    await clear.click();
    await visiblePeople([cancelled,unknown,first,second,original,pending,confirmed]);
    for(const person of [...added].reverse())assert.equal((await page.request.delete(`${endpoint}/participants/${person.id}`,{headers})).status(),200);
    await setting(false);
    assert.equal((await page.request.patch(`${endpoint}/capacity`,{headers,data:{capacity}})).status(),200);
    await controls.getByRole('button',{name:'登録順に戻す',exact:true}).click();
    await page.reload();await expectReceptionCounts([0,1,0,0,0]);
  });

  await step('開催要項プレビュー・PDFダウンロード・非公開項目の除外',async()=>{
    await page.goto(`${base}/seminars/${eventId}`);
    const response=await page.request.patch(`${base}/api/seminars/${eventId}`,{headers:{Origin:base},data:{external_payment:{travel:7654321,honorarium:1234567},notes:'WEB非公開の運営メモ'}});assert.equal(response.status(),200);
    const [outline]=await Promise.all([context.waitForEvent('page'),page.getByRole('link',{name:'開催要項PDF',exact:true}).click()]);
    await expect(outline.getByRole('heading',{name:'開催要項PDF',exact:true})).toBeVisible();
    const preview=outline.getByRole('article',{name:'開催要項プレビュー',exact:true});
    await expect(preview).toContainText(eventName);await expect(preview).toContainText('歯科衛生士');
    for(const text of ['WEB非公開の運営メモ','7,654,321','1,234,567','お車代','謝礼','予算総額','参加人数'])await expect(preview).not.toContainText(text);
    await layout('開催要項プレビュー',outline);await screenshot('event-outline',outline);
    // A failed PDF response preserves the preview and can be retried.
    await outline.route(`${base}/api/seminars/${eventId}/outline/pdf`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'検証用のPDF作成エラー'})}),{times:1});
    await outline.getByRole('button',{name:'PDFをダウンロード',exact:true}).click();
    await expect(outline.locator('[role="alert"]:not(#__next-route-announcer__)')).toContainText('検証用のPDF作成エラー');await expect(preview).toContainText(eventName);
    const [download]=await Promise.all([outline.waitForEvent('download'),outline.getByRole('button',{name:'PDFをダウンロード',exact:true}).click()]);
    assert.match(download.suggestedFilename(),/_開催要項\.pdf$/);
    const pdfPath=join(output,String(page.viewportSize().width),'event-outline.pdf');mkdirSync(join(output,String(page.viewportSize().width)),{recursive:true});await download.saveAs(pdfPath);
    const info=execFileSync('pdfinfo',[pdfPath],{encoding:'utf8'}),text=execFileSync('pdftotext',['-layout',pdfPath,'-'],{encoding:'utf8'});
    assert.match(info,/Page size:\s+595\.28 x 841\.89 pts \(A4\)/);assert.match(info,/JavaScript:\s+no/);assert.ok(text.includes('開催要項'));assert.ok(text.includes('歯周基本治療研究会'));assert.ok(text.includes(eventName));assert.ok(text.includes('歯科衛生士'));
    for(const privateText of ['WEB非公開の運営メモ','7,654,321','1,234,567','予算総額','参加人数'])assert.ok(!text.includes(privateText));
    if(method==='ONLINE')assert.ok(!text.includes('UI検証の会場・配信拠点'));
    await outline.close();
  });
  await step('削除失敗時の表示保持と参加者・イベント削除', async () => {
    await page.goto(`${base}/seminars/${eventId}/participants`);
    await showParticipantDetails();
    await expect(page.getByRole('button', { name: '削除', exact: true })).toBeVisible();
    const participantId = db.prepare('SELECT id FROM participants').get().id;
    await page.route(`${base}/api/seminars/${eventId}/participants/${participantId}`, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '検証用の削除エラー' }) }), { times: 1 });
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '削除', exact: true }).click();
    await expect(page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('alert').filter({ hasText: '検証用の削除エラー' })).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM participants').get().n, 1);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '削除', exact: true }).click();
    await expect(page.getByText('参加者がまだいません', { exact: true })).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM participants').get().n, 0);
    await page.goto(`${base}/seminars/${eventId}`);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '削除', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'イベント一覧', exact: true })).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM seminars').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM event_tasks').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM event_staff').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM event_lunch_plans').get().n, 0);
  });
  await step('ログアウト後の再アクセス拒否', async () => {
    await openSystemMenu();await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible();
    await page.goto(`${base}/dashboard`);
    await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible();
    assert.equal((await page.request.get(`${base}/api/dashboard`)).status(), 401);
  });
}

for (const [name, viewport] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }], ['narrow-mobile', { width: 320, height: 700 }]]) {
  await test(`${name}: member browser workflow`, { timeout: 150000 }, () => harness(name, viewport, memberFlow));
}

await test('administrator: MFA enrollment, code confirmation and access control', { timeout: 60000 }, () => harness('admin', { width: 1280, height: 900 }, async ({ page, context, password, step, screenshot }) => {
  let secret;
  await step('MFA登録前の管理API拒否', async () => {
    await login(page, password, 'admin@example.invalid');
    await expect(page.getByRole('heading', { name: '認証アプリの登録', exact: true })).toBeVisible();
    assert.equal((await page.request.get(`${base}/api/seminars`)).status(), 401);
    secret = remember((await page.locator('code').textContent()).trim());
  });
  await step('MFA確認後の管理者アクセス', async () => {
    await page.getByLabel('認証アプリの確認コード', { exact: true }).fill(remember(totpCode(secret)));
    await page.getByRole('button', { name: '確認する', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'イベント一覧', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'アカウント一覧', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'アカウント一覧', exact: true })).toBeVisible();
    assert.equal((await page.request.get(`${base}/api/admin/users`)).status(), 200);
    assert.ok((await context.cookies()).some((item) => item.name === 'smile_session' && item.httpOnly));
    await screenshot('accounts');
  });
}));

await test('native login: JavaScript disabled, password errors, CSRF, MFA enrollment and expiry', { timeout: 60000 }, () => harness('native-login', { width: 390, height: 844 }, async ({ page, context, password, db, step }) => {
  await step('JavaScriptなしのログイン・エラー表示・セッション', async () => {
    await page.goto(`${base}/login`);
    await page.getByLabel('メールアドレス', { exact: true }).fill('member@example.invalid');
    await page.getByLabel('パスワード', { exact: true }).fill('incorrect-synthetic-password');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('メールアドレスまたはパスワード');
    assert.ok(!page.url().includes('incorrect-synthetic-password'));
    await page.getByLabel('メールアドレス', { exact: true }).fill('member@example.invalid');
    await page.getByLabel('パスワード', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await page.waitForURL(url => !url.pathname.startsWith('/login'));
    assert.equal((await page.request.get(`${base}/api/auth/me`)).status(), 200);
    assert.equal((await page.request.get(`${base}/api/admin/users`)).status(), 403);
    assert.ok((await context.cookies()).some(c => c.name === 'smile_session' && c.httpOnly && c.secure && c.sameSite === 'Strict'));
  });
  await step('JavaScriptなしの履歴表示と50件ごとのページ移動', async () => {
    const created = await page.request.post(`${base}/api/seminars`, { headers: { Origin: base }, data: { name: '架空の履歴確認', occurrence_type: 'SINGLE', dates: [], generate_tasks: false } });
    assert.equal(created.status(), 201);
    const event = await created.json();
    const registered = await page.request.post(`${base}/api/seminars/${event.id}/participants`, { headers: { Origin: base }, data: { name: '架空の履歴参加者', amount_due: 10000 } });
    assert.equal(registered.status(), 201);
    const person = await registered.json();
    const actor = db.prepare('SELECT id FROM auth_users WHERE email=?').get('member@example.invalid');
    const snapshot = JSON.stringify({ amount_due: 8000, paid_amount: null, payment_status: 'unpaid', payment_method: null });
    const insert = db.prepare('INSERT INTO participant_payment_history(seminar_id,participant_id,actor_id,before_json,after_json) VALUES(?,?,?,?,?)');
    for (let i = 0; i < 50; i++) insert.run(event.id, person.id, actor.id, snapshot, snapshot);
    await page.goto(`${base}/seminars/${event.id}/participants/${person.id}/history`);
    const cards = page.getByRole('list', { name: '請求・入金の履歴一覧' }).getByRole('listitem');
    await expect(cards).toHaveCount(50);
    await expect(cards.first()).toContainText('member@example.invalid');
    await page.getByRole('link', { name: 'さらに古い履歴を見る', exact: true }).click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('登録時の記録');
    await expect(cards.first()).toContainText('¥10,000');
    await page.getByRole('link', { name: '最新の履歴を見る', exact: true }).click();
    await expect(cards).toHaveCount(50);
  });
  await step('JavaScriptなしの受付履歴と50件ごとのページ移動',async()=>{
    const person=db.prepare('SELECT * FROM participants').get(),actor=db.prepare('SELECT id FROM auth_users WHERE email=?').get('member@example.invalid');
    const insert=db.prepare('INSERT INTO participant_reception_history(participant_id,seminar_id,revision,actor_id,before_status,after_status,changed_at) VALUES(?,?,?,?,?,?,?)');
    for(let revision=2;revision<=51;revision++)insert.run(person.id,person.seminar_id,revision,actor.id,'pending','confirmed','2026-12-03T15:30:00.000Z');
    const before=db.prepare('SELECT * FROM participant_reception_history WHERE participant_id=? ORDER BY revision').all(person.id);
    await page.goto(`${base}/seminars/${person.seminar_id}/participants/${person.id}/reception-history`);
    const cards=page.getByRole('list',{name:'受付状態の履歴一覧',exact:true}).getByRole('listitem');
    await expect(cards).toHaveCount(50);await expect(cards.first()).toContainText('受付状態の記録 #51');
    await expect(cards.first()).toContainText('2026/12/04 00:30:00');
    await page.getByRole('link',{name:'さらに古い履歴を見る',exact:true}).click();
    await expect(cards).toHaveCount(1);await expect(cards.first()).toContainText('受付状態の記録 #1');
    await expect(cards.first()).toContainText('記録なし');
    await page.getByRole('link',{name:'最新の履歴を見る',exact:true}).click();
    await expect(cards).toHaveCount(50);
    assert.deepEqual(db.prepare('SELECT * FROM participant_reception_history WHERE participant_id=? ORDER BY revision').all(person.id),before);
  });
  await context.clearCookies();
  await step('通常フォームでも異なるOriginと不正入力を拒否', async () => {
    const foreign = await page.request.post(`${base}/api/auth/form`, { form: { stage: 'password', email: 'member@example.invalid', password }, headers: { Origin: 'https://foreign.example.invalid' } });
    assert.equal(foreign.status(), 403);
    const malformed = await page.request.post(`${base}/api/auth/form`, { data: 'stage=password&email=one&email=two&password=incorrect', headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, maxRedirects: 0 });
    assert.equal(malformed.status(), 303);
    assert.ok(malformed.headers().location.endsWith('/login/basic?error=format&restart=1'));
    assert.equal((await page.request.get(`${base}/api/auth/me`)).status(), 401);
  });
  await step('JavaScriptなしでも管理者のMFA登録と確認を必須にする', async () => {
    await page.goto(`${base}/login/basic`);
    await page.getByLabel('メールアドレス', { exact: true }).fill('admin@example.invalid');
    await page.getByLabel('パスワード', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('heading', { name: '認証アプリの登録', exact: true })).toBeVisible();
    const secret = remember(await page.locator('code').innerText());
    assert.equal((await page.request.get(`${base}/api/admin/users`)).status(), 401);
    const code = remember(totpCode(secret));
    await page.getByLabel('認証アプリの確認コード', { exact: true }).fill(code === '000000' ? '111111' : '000000');
    await page.getByRole('button', { name: '確認する', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('確認コード');
    await page.getByLabel('認証アプリの確認コード', { exact: true }).fill(remember(totpCode(secret)));
    await page.getByRole('button', { name: '確認する', exact: true }).click();
    await page.waitForURL(url => !url.pathname.startsWith('/login'));
    assert.equal((await page.request.get(`${base}/api/admin/users`)).status(), 200);
  });
  await context.clearCookies();
  await step('既存MFAと期限切れチャレンジの保護', async () => {
    await page.goto(`${base}/login/basic`);
    await page.getByLabel('メールアドレス', { exact: true }).fill('admin@example.invalid');
    await page.getByLabel('パスワード', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('heading', { name: '本人確認', exact: true })).toBeVisible();
    await expect(page.locator('code')).toHaveCount(0);
    db.prepare("UPDATE auth_sessions SET expires_at=0 WHERE kind='password'").run();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible();
    assert.equal((await page.request.get(`${base}/api/admin/users`)).status(), 401);
  });
}, false));

async function compactFlow({page,db,password,step,layout,screenshot}){
  await login(page,password);await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  const headers={Origin:base};
  const response=await page.request.post(`${base}/api/seminars`,{headers,data:{name:'【架空】130名の一覧確認',occurrence_type:'SINGLE',dates:['2027-06-01']}});assert.equal(response.status(),201,await response.text());
  const event=await response.json(),endpoint=`${base}/api/seminars/${event.id}`,people=[];
  for(let i=1;i<=130;i++){
    const result=await page.request.post(endpoint+'/participants',{headers,data:{name:`【架空】参加者${String(i).padStart(3,'0')}`,role:'dentist',email:`person${i}@example.invalid`,phone:`090-0000-${String(i).padStart(4,'0')}`,amount_due:8000,payment_method:'bank_transfer',payment_status:i===2?'paid':'unpaid',paid_amount:i===2?8800:null,receipt_number:i===2?'COMPACT-TEST-2':'',notes:i===130?'詳細で確認する架空のメモ':''}});
    assert.equal(result.status(),201,await result.text());people.push(await result.json());
  }
  const issued=await page.request.post(`${endpoint}/participants/${people[1].id}/receipt`,{headers});assert.equal(issued.status(),200,await issued.text());
  const receiptBefore=db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(people[1].id);
  const otherBefore=db.prepare('SELECT * FROM participants WHERE id=?').get(people[1].id);
  const record=name=>page.viewportSize().width>=1280?page.getByRole('table',{name:'参加者名簿一覧',exact:true}).locator('tbody tr').filter({hasText:name}):page.locator('[aria-label="参加者カード一覧"] article').filter({hasText:name});
  const search=page.getByLabel('氏名・メール・電話番号で検索',{exact:true});
  const tables=['participants','participant_receipts','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','seminars'];
  const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));
  await page.goto(`${base}/seminars/${event.id}/participants`);await expect(search).toBeVisible();
  await step('130名の簡易表示・50名のページ送り・検索と絞り込み・詳細表示は保存しない',async()=>{
    const before=snapshot(),mutations=[],listener=r=>{if(['POST','PATCH','DELETE'].includes(r.method()))mutations.push(r.url());};page.on('request',listener);
    const rows=page.getByRole('table',{name:'参加者名簿一覧',exact:true}).locator('tbody tr');
    await expect(rows).toHaveCount(50);await expect(page.getByRole('dialog')).toHaveCount(0);
    assert.ok((await rows.first().boundingBox()).height<=80,'normal compact row must not become a tall financial card');
    await expect(rows.last()).toContainText('参加者050');
    const pager=page.getByRole('navigation',{name:'参加者一覧のページ切り替え',exact:true}).first();
    await pager.getByRole('button',{name:'次のページ',exact:true}).click();await expect(rows.first()).toContainText('参加者051');
    await pager.getByRole('button',{name:'次のページ',exact:true}).click();await expect(rows).toHaveCount(30);await expect(rows.first()).toContainText('参加者101');await expect(pager.getByRole('button',{name:'次のページ',exact:true})).toBeDisabled();
    await page.getByLabel('1ページの人数',{exact:true}).selectOption('100');await expect(rows).toHaveCount(100);await expect(rows.first()).toContainText('参加者001');
    await search.fill('参加者130');await expect(rows).toHaveCount(1);await expect(rows.first()).toContainText('参加者130');
    await rows.first().getByRole('button',{name:'詳細',exact:true}).click();
    const detail=page.getByRole('dialog',{name:'参加者の詳細',exact:true});await expect(detail).toBeVisible();await expect(detail).toContainText('person130@example.invalid');await expect(detail).toContainText('090-0000-0130');await expect(detail).toContainText('詳細で確認する架空のメモ');await expect(detail).toContainText('請求額：¥8,000');
    await page.keyboard.press('Escape');await expect(detail).toBeHidden();await expect(rows.first().getByRole('button',{name:'詳細',exact:true})).toBeFocused();
    await page.getByLabel('入金状態で絞り込み',{exact:true}).selectOption('paid');await expect(page.getByText('条件に一致する参加者はいません',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'検索をクリア',exact:true}).click();await expect(rows).toHaveCount(1);await expect(rows.first()).toContainText('参加者002');
    await page.getByRole('button',{name:'絞り込みを解除',exact:true}).click();await expect(rows).toHaveCount(100);await expect(page.getByText('参加者総数',{exact:true}).locator('..')).toContainText('130名');
    await page.getByLabel('並べ替え項目',{exact:true}).selectOption('payment');await page.getByLabel('並びの向き',{exact:true}).selectOption('desc');await expect(rows.first()).toContainText('参加者002');
    await page.getByRole('button',{name:'登録順に戻す',exact:true}).click();await page.getByLabel('1ページの人数',{exact:true}).selectOption('50');
    await layout('130名の簡易一覧');await page.getByRole('table',{name:'参加者名簿一覧',exact:true}).locator('..').screenshot({path:join(output,'compact-130','compact-table.png')});await screenshot('compact-roster-130');
    page.off('request',listener);assert.deepEqual(mutations,[]);assert.deepEqual(snapshot(),before);
  });
  await step('簡易一覧から入金確認・出席・受付を正しい参加者だけに保存',async()=>{
    await search.fill('参加者001');const row=record(people[0].name);
    await row.getByRole('button',{name:'入金登録',exact:true}).click();
    const form=page.getByRole('dialog',{name:'参加者を編集',exact:true}),amount=form.getByLabel('確認した入金額（円）',{exact:true});await expect(amount).toBeFocused();await amount.fill('8800');
    await page.route(`${endpoint}/participants/${people[0].id}`,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'架空の入金保存エラー'})}),{times:1});
    await form.getByRole('button',{name:'保存',exact:true}).click();await expect(form.getByRole('alert')).toContainText('架空の入金保存エラー');await expect(amount).toHaveValue('8800');assert.equal(db.prepare('SELECT payment_status FROM participants WHERE id=?').get(people[0].id).payment_status,'unpaid');
    await form.getByRole('button',{name:'保存',exact:true}).click();await expect(form).toBeHidden();await expect(row).toContainText('入金済');
    const paid=db.prepare('SELECT * FROM participants WHERE id=?').get(people[0].id);assert.equal(paid.paid_amount,8800);assert.equal(paid.amount_due,8000);assert.equal(paid.payment_status,'paid');
    await row.getByRole('button',{name:'出席にする',exact:true}).click();await expect(row.getByRole('button',{name:'出席を取り消す',exact:true})).toBeVisible();assert.equal(db.prepare('SELECT attended FROM participants WHERE id=?').get(people[0].id).attended,1);
    await row.getByRole('button',{name:'受付状態を変更',exact:true}).click();const reception=page.getByRole('dialog',{name:'受付状態を変更',exact:true});await reception.getByLabel('変更後の受付状態',{exact:true}).selectOption('confirmed');await reception.getByRole('button',{name:'受付状態を保存',exact:true}).click();await expect(row.locator('[data-reception-status]')).toContainText('受付確定');
    assert.deepEqual(db.prepare('SELECT * FROM participants WHERE id=?').get(people[1].id),otherBefore);assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(people[1].id),receiptBefore);
  });
  await step('発行済みの入金情報ロック・領収書保持とキャンセルのグレー表示',async()=>{
    await search.fill('参加者002');const row=record(people[1].name);await expect(row.getByRole('button',{name:'入金登録',exact:true})).toHaveCount(0);await expect(row.getByRole('link',{name:'領収書',exact:true})).toBeVisible();
    await row.getByRole('button',{name:'詳細',exact:true}).click();await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('button',{name:'編集',exact:true}).click();
    const editor=page.getByRole('dialog',{name:'参加者を編集',exact:true});await expect(editor.getByLabel('確認した入金額（円）',{exact:true})).toBeDisabled();await expect(editor.getByLabel('領収書No.',{exact:true})).toBeDisabled();await editor.getByRole('button',{name:'キャンセル',exact:true}).click();assert.deepEqual(db.prepare('SELECT * FROM participant_receipts WHERE participant_id=?').get(people[1].id),receiptBefore);
    await row.getByRole('button',{name:'受付状態を変更',exact:true}).click();const reception=page.getByRole('dialog',{name:'受付状態を変更',exact:true});await reception.getByLabel('変更後の受付状態',{exact:true}).selectOption('cancelled');await reception.getByRole('button',{name:'受付状態を保存',exact:true}).click();await expect(row).toHaveAttribute('data-reception','cancelled');
    assert.equal(db.prepare('SELECT count(*) n FROM participant_mail_outbox').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM outbound_mail_history').get().n,0);
  });
  await step('100名を含む名簿のPC・タブレット・スマートフォン幅と状態保持',async()=>{
    await page.getByRole('button',{name:'検索をクリア',exact:true}).click();await page.getByLabel('1ページの人数',{exact:true}).selectOption('25');const before=snapshot();
    try{for(const width of [1280,1024,768,390,320]){
      await page.setViewportSize({width,height:900});await layout('簡易一覧 '+width);
      const rows=width>=1280?page.getByRole('table',{name:'参加者名簿一覧',exact:true}).locator('tbody tr'):page.locator('[aria-label="参加者カード一覧"] article');await expect(rows).toHaveCount(25);
      const button=rows.first().getByRole('button',{name:'詳細',exact:true});assert.ok((await button.boundingBox()).height>=43);
      if(width===390){await rows.first().screenshot({path:join(output,'compact-130','compact-mobile-card.png')});}
    }}finally{await page.setViewportSize({width:1280,height:900});}
    assert.deepEqual(snapshot(),before);
  });
}
await test('compact: 130 synthetic participants, details and quick operations',{timeout:180000},()=>harness('compact-130',{width:1280,height:900},compactFlow));

async function receiptMailFlow({page,context,db,password,step,layout,screenshot}){
  const headers={Origin:base};
  await login(page,password);await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  const event=await (await page.request.post(`${base}/api/seminars`,{headers,data:{name:'【架空】領収書メール確認',occurrence_type:'SINGLE',dates:['2027-06-01']}})).json();
  const person=await (await page.request.post(`${base}/api/seminars/${event.id}/participants`,{headers,data:{name:'【架空】メール確認用参加者',email:'receipt-person@example.invalid',role:'dentist',payment_method:'bank_transfer',payment_status:'paid',paid_amount:8800,amount_due:8000,receipt_name:'【架空】発行時の医院 御中',receipt_number:'MAIL-REVIEW-8800'}})).json();
  const endpoint=`${base}/api/seminars/${event.id}/participants/${person.id}`,url=`${base}/seminars/${event.id}/participants/${person.id}/receipt-mail`;
  const tables=['participants','participant_receipts','participant_receipt_name_revisions','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','seminars'];
  const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));
  await step('領収書メールは未認証・別イベント・別Originを拒否し、表示だけで発行しない',async()=>{
    const guest=await context.browser().newContext();try{assert.equal((await guest.request.get(endpoint+'/receipt-mail')).status(),401);}finally{await guest.close();}
    assert.equal((await page.request.get(`${base}/api/seminars/${event.id+999}/participants/${person.id}/receipt-mail`)).status(),404);
    assert.equal((await page.request.post(endpoint+'/receipt-mail',{headers:{Origin:'https://wrong.example.invalid'},data:{action:'prepare'}})).status(),403);
    await page.goto(url);await expect(page.getByRole('heading',{name:'領収書メールを確認',exact:true})).toBeVisible();await expect(page.getByText('先に領収書を発行し、宛名と金額を確認してください',{exact:false})).toBeVisible();
    assert.equal(db.prepare('SELECT count(*) n FROM participant_receipts').get().n,0);assert.equal(db.prepare('SELECT count(*) n FROM participant_mail_outbox').get().n,0);
    assert.equal((await page.request.post(endpoint+'/receipt',{headers})).status(),200);
    assert.equal((await page.request.post(endpoint+'/receipt/addressee',{headers,data:{name:'【架空】確認済み医院 御中',expected_revision:0}})).status(),200);
  });
  await step('名簿の詳細から領収書メールへ移動し、宛先・文面と最新の宛名を確認',async()=>{
    await page.goto(`${base}/seminars/${event.id}/participants`);
    const record=page.viewportSize().width>=1280?page.getByRole('table',{name:'参加者名簿一覧',exact:true}).locator('tbody tr'):page.locator('[aria-label="参加者カード一覧"] article');
    await record.getByRole('button',{name:'詳細',exact:true}).click();await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('link',{name:'領収書メールを確認',exact:true}).click();
    await expect(page.getByRole('heading',{name:'領収書メールを確認',exact:true})).toBeVisible();await expect(page.getByText('検証用環境です。文面とPDFを確認できます。実メールの送信は停止しています。',{exact:true})).toBeVisible();
    await expect(page.getByText('宛名：【架空】確認済み医院 御中',{exact:true})).toBeVisible();
    await page.getByLabel('宛先（1件）',{exact:true}).fill('confirmation-recipient@example.invalid');await page.getByLabel('件名',{exact:true}).fill('【架空】領収書のご案内');
    await page.getByLabel('本文',{exact:true}).fill('【架空】ご入金8,800円を確認しました。添付の宛名訂正版をご確認ください。');
    await layout('領収書メール編集');await screenshot('receipt-mail-edit');
  });
  await step('添付PDFの保存と確認取消は名簿・入金・領収書・送信履歴を変更しない',async()=>{
    const before=snapshot();await page.getByRole('button',{name:'宛先・本文・添付PDFを確認',exact:true}).click();
    const final=page.getByRole('region',{name:'送信前の最終確認',exact:true});await expect(final).toBeVisible();await expect(final).toContainText('confirmation-recipient@example.invalid');
    const checkbox=final.getByRole('checkbox');await expect(checkbox).toBeDisabled();
    const [download]=await Promise.all([page.waitForEvent('download'),final.getByRole('link',{name:'添付PDFを保存して確認',exact:true}).click()]);
    const path=join(output,`receipt-mail-${page.viewportSize().width}.pdf`);await download.saveAs(path);const pdf=db.prepare('SELECT pdf FROM participant_receipt_mail_reviews ORDER BY rowid DESC LIMIT 1').get().pdf;
    const text=execFileSync('pdftotext',['-layout',path,'-'],{encoding:'utf8'}).replace(/\s+/g,'');assert.ok(text.includes('確認済み医院'));assert.ok(text.includes('8,800'));
    const bytes=await (await page.request.get(new URL(await final.getByRole('link',{name:'添付PDFを保存して確認',exact:true}).getAttribute('href'),base).href)).body();assert.deepEqual(bytes,pdf);
    await checkbox.check();await expect(final.getByRole('button',{name:'この内容で送信',exact:true})).toBeDisabled();
    const token=new URL(await final.getByRole('link',{name:'添付PDFを保存して確認',exact:true}).getAttribute('href'),base).searchParams.get('token');
    assert.equal((await page.request.post(endpoint+'/receipt-mail',{headers,data:{action:'send',token,confirmed:true}})).status(),403);
    await layout('領収書メール最終確認');await screenshot('receipt-mail-preview');assert.deepEqual(snapshot(),before);
    await final.getByRole('button',{name:'文面に戻る',exact:true}).click();await expect(page.getByLabel('件名',{exact:true})).toHaveValue('【架空】領収書のご案内');
    await page.getByRole('button',{name:'送信結果を確認（再送しません）',exact:true}).click();await expect(page.getByRole('status')).toContainText('再送は行っていません');assert.deepEqual(snapshot(),before);
    await page.getByRole('link',{name:'← 参加者名簿に戻る',exact:true}).click();await expect(page.getByRole('heading',{name:'参加者名簿',exact:true})).toBeVisible();assert.deepEqual(snapshot(),before);
  });
}
for(const [name,viewport] of [['receipt-mail-desktop',{width:1280,height:900}],['receipt-mail-mobile',{width:390,height:844}],['receipt-mail-narrow',{width:320,height:700}]]){
  await test(name+': receipt mail review without external delivery',{timeout:90000},()=>harness(name,viewport,receiptMailFlow,true,{SMILE_VERIFICATION_MODE:'1'}));
}

async function eventStatusFlow({page,context,db,password,step,layout,screenshot}){
  await login(page,password);await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  const headers={Origin:base};
  await step('イベント状況はログイン必須・空の一覧・登録への入口を表示',async()=>{
    const guest=await context.browser().newContext();try{assert.equal((await guest.request.get(base+'/api/event-status')).status(),401);}finally{await guest.close();}
    await page.getByRole('link',{name:'イベント状況をまとめて見る',exact:true}).click();await expect(page.getByRole('heading',{name:'イベント状況の一覧',exact:true})).toBeVisible();await expect(page.getByText('イベントはまだ登録されていません。',{exact:true})).toBeVisible();
    await layout('イベント状況0件');
  });
  const events=[];
  for(const [name,dates,type] of [['【架空】ＡＢＣ 状況一覧',['2027-06-01','2027-06-08'],'BASIC_COURSE'],['【架空】定員ゼロ',['2020-01-01'],'SEMINAR'],['【架空】受付未設定',[],'SEMINAR'],['【架空】定員超過',['2027-01-01'],'LECTURE']]){
    const response=await page.request.post(base+'/api/seminars',{headers,data:{name,dates,event_type:type,occurrence_type:'MULTIPLE'}});assert.equal(response.status(),201);events.push(await response.json());
  }
  for(const [event,states] of [[events[0],['pending','confirmed','waitlisted','cancelled']],[events[2],[null]],[events[3],['pending','confirmed']]]){
    for(const [i,state] of states.entries()){
      const r=await page.request.post(`${base}/api/seminars/${event.id}/participants`,{headers,data:{name:'【架空】一覧用参加者'+i,email:'private@example.invalid',role:'dentist',payment_status:state==='confirmed'?'paid':'unpaid',payment_method:'bank_transfer',paid_amount:state==='confirmed'?8800:null,amount_due:8000}});assert.equal(r.status(),201);const person=await r.json();
      if(state===null)db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(person.id);else db.prepare('UPDATE participant_reception SET status=? WHERE participant_id=?').run(state,person.id);
    }
  }
  for(const [i,capacity] of [[0,3],[1,0],[2,10],[3,1]])db.prepare('UPDATE seminars SET capacity=? WHERE id=?').run(capacity,events[i].id);
  const tables=['seminars','participants','participant_receipts','participant_receipt_name_revisions','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','event_tasks'];
  const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));const before=snapshot();
  const record=name=>page.viewportSize().width>=1280?page.getByRole('table',{name:'イベント状況一覧',exact:true}).locator('tbody tr').filter({hasText:name}):page.getByRole('region',{name:'イベント状況カード一覧',exact:true}).getByRole('article').filter({hasText:name});
  await step('混在する受付状態・残席・未入金・待機人数は名簿と一致し個人情報を返さない',async()=>{
    await page.getByRole('button',{name:'最新の状況に更新',exact:true}).click();await expect(page.getByText('4件を表示／全4件',{exact:true})).toBeVisible();
    const response=await page.request.get(base+'/api/event-status');assert.equal(response.status(),200);assert.match(response.headers()['cache-control'],/no-store/);const data=await response.json();assert.ok(!JSON.stringify(data).includes('private@example.invalid'));
    const a=data.events.find(e=>e.id===events[0].id);assert.equal(a.registrations,4);assert.equal(a.seats.remaining,1);assert.equal(a.unpaid,3);assert.equal(a.seats.counts.waitlisted,1);
    assert.equal(data.events.find(e=>e.id===events[1].id).seats.status,'full');assert.equal(data.events.find(e=>e.id===events[2].id).seats.remaining,null);assert.equal(data.events.find(e=>e.id===events[3].id).seats.excess,1);
    await expect(record(events[0].name)).toContainText('空きあり');await expect(record(events[2].name)).toContainText('要確認');await expect(record(events[1].name)).toContainText('満席');await expect(record(events[3].name)).toContainText('定員超過');
    await layout('イベント状況4件');await screenshot('event-status-list');assert.deepEqual(snapshot(),before);
  });
  await step('名前・種別・開催時期のAND絞り込みと解除・表示合計は保存しない',async()=>{
    await page.getByLabel('イベント名で検索',{exact:true}).fill('abc');await page.getByLabel('イベント種別',{exact:true}).selectOption('BASIC_COURSE');await page.getByLabel('開催時期',{exact:true}).selectOption('UPCOMING');await expect(page.getByText('1件を表示／全4件',{exact:true})).toBeVisible();await expect(page.getByRole('region',{name:'表示中のイベントの合計',exact:true})).toContainText('4名');
    await page.getByLabel('開催時期',{exact:true}).selectOption('PAST');await expect(page.getByText('条件に一致するイベントはありません。',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'絞り込みを解除',exact:true}).click();await page.getByLabel('開催時期',{exact:true}).selectOption('UNDATED');await expect(record(events[2].name)).toBeVisible();await expect(page.getByText('1件を表示／全4件',{exact:true})).toBeVisible();await page.getByRole('button',{name:'絞り込みを解除',exact:true}).click();assert.deepEqual(snapshot(),before);
  });
  await step('名簿への移動・戻りと取得失敗の前回表示・再取得も既存記録を保持',async()=>{
    await record(events[0].name).getByRole('link',{name:'参加者名簿',exact:true}).click();await expect(page.getByRole('heading',{name:'参加者名簿',exact:true})).toBeVisible();await page.goBack();await expect(page.getByText('4件を表示／全4件',{exact:true})).toBeVisible();
    await page.route(base+'/api/event-status',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'架空の取得エラー'})}),{times:1});await page.getByRole('button',{name:'最新の状況に更新',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'架空の取得エラー'})).toContainText('前回取得した状況');await expect(page.getByText('4件を表示／全4件',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'最新の状況に更新',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'架空の取得エラー'})).toHaveCount(0);await expect(record(events[0].name)).toContainText('空きあり');assert.deepEqual(snapshot(),before);
    await layout('更新後のイベント状況');await screenshot('event-status-refreshed');
  });
}
for(const [name,viewport] of [['event-status-desktop',{width:1280,height:900}],['event-status-mobile',{width:390,height:844}],['event-status-narrow',{width:320,height:700}]]){
  await test(name+': event status read-only workflow',{timeout:90000},()=>harness(name,viewport,eventStatusFlow));
}

async function checkInFlow({page,context,db,password,step,layout,screenshot}){
  await login(page,password);await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  const headers={Origin:base},event=await (await page.request.post(base+'/api/seminars',{headers,data:{name:'【架空】当日受付の確認',event_type:'BASIC_COURSE',occurrence_type:'MULTIPLE',dates:['2027-06-01','2027-06-08']}})).json(),endpoint=`${base}/api/seminars/${event.id}`,people=[];
  const total=page.viewportSize().width>=1280?130:8;
  for(let i=1;i<=total;i++){
    const r=await page.request.post(endpoint+'/participants',{headers,data:{name:`【架空】受付参加者${String(i).padStart(3,'0')}`,role:'dentist',email:`checkin${i}@example.invalid`,phone:`090-0000-${String(i).padStart(4,'0')}`,payment_method:'bank_transfer',payment_status:i===2?'paid':'unpaid',paid_amount:i===2?8800:null,amount_due:8000,receipt_name:'【架空】領収書保持医院',notes:'受付モードには表示しないメモ'}});assert.equal(r.status(),201);const p=await r.json();people.push(p);
    const state=i===3?'pending':i===4?null:i===5?'cancelled':i===6?'waitlisted':'confirmed';if(state===null)db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(p.id);else db.prepare('UPDATE participant_reception SET status=? WHERE participant_id=?').run(state,p.id);
  }
  assert.equal((await page.request.post(`${endpoint}/participants/${people[1].id}/receipt`,{headers})).status(),200);
  assert.equal((await page.request.post(`${endpoint}/participants/${people[1].id}/receipt/addressee`,{headers,data:{name:'【架空】宛名訂正済み医院 御中',expected_revision:0}})).status(),200);
  const tables=['seminars','participants','participant_receipts','participant_receipt_name_revisions','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','event_tasks'];
  const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));
  const stripParticipants=records=>records.map(({attended,updated_at,...rest})=>{void attended;void updated_at;return rest;}),before=snapshot();
  const record=name=>page.viewportSize().width>=1280?page.getByRole('table',{name:'当日の受付一覧',exact:true}).locator('tbody tr').filter({hasText:name}):page.getByRole('region',{name:'当日の受付カード一覧',exact:true}).getByRole('article').filter({hasText:name});
  const search=page.getByLabel('氏名・メール・電話番号で検索',{exact:true});
  await step('受付専用APIの認証・同一Origin・対象イベント・入力制約と読取時の記録保持',async()=>{
    const guest=await context.browser().newContext();try{assert.equal((await guest.request.get(endpoint+'/check-in')).status(),401);}finally{await guest.close();}
    const body=await (await page.request.get(endpoint+'/check-in')).json(),version=body.participants[0].version,patch={attended:true,expected_version:version,reception_confirmed:true};assert.equal(body.participants.length,total);assert.ok(!JSON.stringify(body).includes('受付モードには表示しないメモ'));assert.ok(!JSON.stringify(body).includes('paid_amount'));
    assert.equal((await page.request.patch(`${endpoint}/participants/${people[0].id}/attendance`,{headers:{Origin:'https://wrong.example.invalid'},data:patch})).status(),403);
    assert.equal((await page.request.patch(`${endpoint}/participants/${people[0].id}/attendance`,{headers,data:{...patch,paid_amount:1}})).status(),400);
    assert.equal((await page.request.patch(`${base}/api/seminars/${event.id+999}/participants/${people[0].id}/attendance`,{headers,data:patch})).status(),404);assert.deepEqual(snapshot(),before);
    await page.goto(`${base}/seminars/${event.id}/participants`);await page.getByRole('link',{name:'当日の受付モードを開く',exact:true}).click();await expect(page.getByRole('heading',{name:'当日の受付モード',exact:true})).toBeVisible();await expect(search).toBeVisible();
    assert.equal(await page.locator('[data-app-chrome] details[open]').count(),0);await layout('当日の受付モード');
  });
  await step('100名単位のページ送り・検索・状態絞り込みと大きな出席ボタン',async()=>{
    if(total>100){const rows=page.getByRole('table',{name:'当日の受付一覧',exact:true}).locator('tbody tr');await expect(rows).toHaveCount(50);const pager=page.getByRole('navigation',{name:'受付一覧のページ切り替え',exact:true}).first();await pager.getByRole('button',{name:'次のページ',exact:true}).click();await expect(rows.first()).toContainText('受付参加者051');await page.getByLabel('1ページの人数',{exact:true}).selectOption('100');await expect(rows).toHaveCount(100);}
    await search.fill('checkin1@example.invalid');await expect(page.getByText(`1名を表示／名簿全体${total}名`,{exact:true})).toBeVisible();await expect(record(people[0].name)).toBeVisible();const button=record(people[0].name).getByRole('button',{name:'出席登録',exact:true});assert.ok((await button.boundingBox()).height>=47);
    await page.getByText('受付状態・入金・出席で絞り込む',{exact:true}).click();await page.getByLabel('入金状態で絞り込み',{exact:true}).selectOption('paid');await expect(page.getByText('条件に一致する参加者はいません。',{exact:true})).toBeVisible();await page.getByRole('button',{name:'絞り込みを解除',exact:true}).click();await expect(record(people[0].name)).toBeVisible();await page.getByText('受付状態・入金・出席で絞り込む',{exact:true}).click();await layout('受付検索');await screenshot('check-in-search');assert.deepEqual(snapshot(),before);
  });
  await step('未入金の参加者も出席のみ保存し、取消は確認・再到達でも反転しない',async()=>{
    const row=record(people[0].name);await row.getByRole('button',{name:'出席登録',exact:true}).click();await expect(page.getByRole('status')).toContainText('出席を登録しました');await expect(row.getByRole('button',{name:'出席を取り消す',exact:true})).toBeVisible();assert.equal(db.prepare('SELECT attended FROM participants WHERE id=?').get(people[0].id).attended,1);assert.equal(db.prepare('SELECT payment_status FROM participants WHERE id=?').get(people[0].id).payment_status,'unpaid');
    await layout('受付登録済み');await screenshot('check-in-registered');page.once('dialog',d=>d.dismiss());await row.getByRole('button',{name:'出席を取り消す',exact:true}).click();assert.equal(db.prepare('SELECT attended FROM participants WHERE id=?').get(people[0].id).attended,1);
    page.once('dialog',d=>d.accept());await row.getByRole('button',{name:'出席を取り消す',exact:true}).click();await expect(page.getByRole('status')).toContainText('出席を取り消しました');
    const info=await (await page.request.get(endpoint+'/check-in')).json(),v=info.participants.find(p=>p.id===people[0].id).version,send=()=>page.request.patch(`${endpoint}/participants/${people[0].id}/attendance`,{headers,data:{attended:true,expected_version:v,reception_confirmed:true}});
    const result=await Promise.all([send(),send()]);for(const r of result)assert.equal(r.status(),200);assert.equal((await result[0].json()).changed!==(await result[1].json()).changed,true);assert.equal(db.prepare('SELECT attended FROM participants WHERE id=?').get(people[0].id).attended,1);
    await page.getByRole('button',{name:'最新の状況に更新',exact:true}).click();await expect(row.getByRole('button',{name:'出席を取り消す',exact:true})).toBeVisible();
  });
  await step('確認待ち/未設定の確認、キャンセル/待機者の抑止、古い版と保存結果不明の安全な再取得',async()=>{
    for(const i of [2,3]){await search.fill(people[i].name);const row=record(people[i].name);page.once('dialog',d=>d.dismiss());await row.getByRole('button',{name:'出席登録',exact:true}).click();assert.equal(db.prepare('SELECT attended FROM participants WHERE id=?').get(people[i].id).attended,0);page.once('dialog',d=>d.accept());await row.getByRole('button',{name:'出席登録',exact:true}).click();await expect(row.getByRole('button',{name:'出席を取り消す',exact:true})).toBeVisible();}
    for(const i of [4,5]){await search.fill(people[i].name);await expect(record(people[i].name).getByRole('button',{name:'出席登録',exact:true})).toBeDisabled();}
    await search.fill(people[6].name);db.prepare('UPDATE participants SET email=? WHERE id=?').run('changed@example.invalid',people[6].id);await record(people[6].name).getByRole('button',{name:'出席登録',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'ほかの操作'})).toBeVisible();assert.equal(db.prepare('SELECT attended FROM participants WHERE id=?').get(people[6].id).attended,0);
    await page.getByRole('button',{name:'最新の状況に更新',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'ほかの操作'})).toHaveCount(0);
    let saves=0;await page.route(`${endpoint}/participants/${people[6].id}/attendance`,async route=>{saves++;const response=await route.fetch();assert.equal(response.status(),200);await route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'架空の応答欠落'})});},{times:1});
    await record(people[6].name).getByRole('button',{name:'出席登録',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'架空の応答欠落'})).toBeVisible();assert.equal(saves,1);assert.equal(db.prepare('SELECT attended FROM participants WHERE id=?').get(people[6].id).attended,1);
    await page.getByRole('button',{name:'最新の状況に更新',exact:true}).click();await expect(record(people[6].name).getByRole('button',{name:'出席を取り消す',exact:true})).toBeVisible();assert.equal(saves,1);
    await search.fill(people[7].name);await page.clock.install();let entered,release;const waiting=new Promise(resolve=>{entered=resolve;}),held=new Promise(resolve=>{release=resolve;});
    const stalled=async route=>{entered();await held;await route.abort().catch(()=>{});};const stalledUrl=`${endpoint}/participants/${people[7].id}/attendance`;await page.route(stalledUrl,stalled);
    try{await record(people[7].name).getByRole('button',{name:'出席登録',exact:true}).click();await waiting;await page.clock.fastForward(21000);await expect(page.getByRole('alert').filter({hasText:'保存結果を確認できませんでした'})).toBeVisible();}
    finally{release();await page.unroute(stalledUrl,stalled);}
    await page.getByRole('button',{name:'最新の状況に更新',exact:true}).click();await expect(record(people[7].name).getByRole('button',{name:'出席登録',exact:true})).toBeEnabled();assert.equal(db.prepare('SELECT attended FROM participants WHERE id=?').get(people[7].id).attended,0);
    // The deliberate fixture email edit is not an attendance write.
    const after=snapshot();const expected=before.participants.map(p=>p.id===people[6].id?{...p,email:'changed@example.invalid'}:p);assert.deepEqual(stripParticipants(after.participants),stripParticipants(expected));for(const table of tables)if(table!=='participants')assert.deepEqual(after[table],before[table],table);
    await page.getByRole('link',{name:'参加者名簿に戻る',exact:true}).click();await expect(page.getByRole('heading',{name:'参加者名簿',exact:true})).toBeVisible();const roster=await (await page.request.get(endpoint+'/participants')).json();assert.equal(roster.filter(p=>p.attended).length,4);
  });
}
for(const [name,viewport] of [['check-in-desktop',{width:1280,height:900}],['check-in-mobile',{width:390,height:844}],['check-in-narrow',{width:320,height:700}]]){
  await test(name+': attendance-only registration workflow',{timeout:120000},()=>harness(name,viewport,checkInFlow));
}

async function kanaExportFlow({page,context,db,password,step,layout,screenshot}){
  await login(page,password);await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();const headers={Origin:base};
  const event=await (await page.request.post(base+'/api/seminars',{headers,data:{name:'【架空】読みと名簿出力',event_type:'SEMINAR',occurrence_type:'SINGLE',dates:['2027-06-01']}})).json(),endpoint=`${base}/api/seminars/${event.id}`,people=[];
  for(let i=1;i<=32;i++){
    const kana=['','アオキ','ガトウ','パク','ナカムラ','ヤマダ','ワタナベ'][(i-1)%7],paid=i%3===0;
    const r=await page.request.post(endpoint+'/participants',{headers,data:{name:`【架空】出力参加者${String(i).padStart(3,'0')}`,name_kana:kana,role:'dentist',email:`kana${i}@example.invalid`,phone:'090-0000-0000',payment_status:paid?'paid':'unpaid',payment_method:'bank_transfer',paid_amount:paid?8800:null,amount_due:8000,receipt_name:'【架空】印刷保持医院',notes:'PDFに出さない内部メモ'}});assert.equal(r.status(),201,await r.text());const p=await r.json();people.push(p);db.prepare('UPDATE participant_reception SET status=? WHERE participant_id=?').run(['confirmed','pending','cancelled','waitlisted'][(i-1)%4],p.id);
  }
  assert.equal((await page.request.post(`${endpoint}/participants/${people[2].id}/receipt`,{headers})).status(),200);
  const tables=['participants','participant_receipts','participant_receipt_name_revisions','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','seminars','event_tasks'];
  const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));const before=snapshot();
  const record=(name,checkin=false)=>page.viewportSize().width>=1280?page.getByRole('table',{name:checkin?'当日の受付一覧':'参加者名簿一覧',exact:true}).locator('tbody tr').filter({hasText:name}):page.locator(checkin?'[aria-label="当日の受付カード一覧"] article':'[aria-label="参加者カード一覧"] article').filter({hasText:name});
  const kanaBar=()=>page.getByRole('region',{name:'読み方の先頭で絞り込み',exact:true});
  async function downloadPdf(expectedCount,label){
    const dialog=page.getByRole('dialog',{name:'参加者名簿の印刷・PDF出力',exact:true});await dialog.getByRole('button',{name:'印刷用PDFを作成',exact:true}).click();await expect(dialog.getByRole('status')).toContainText(`${expectedCount}名のPDF`);
    await layout('名簿PDF出力の確認');await screenshot(label);const [download]=await Promise.all([page.waitForEvent('download'),dialog.getByRole('link',{name:'PDFを保存',exact:true}).click()]);const path=join(output,label+'-'+page.viewportSize().width+'.pdf');await download.saveAs(path);const text=execFileSync('pdftotext',['-layout',path,'-'],{encoding:'utf8'});assert.ok(!text.includes('PDFに出さない内部メモ'));return {dialog,text};
  }
  await step('あかさたなはまやらわ・未登録と状態条件を組み合わせ、読み保存でも入金・領収書を保持',async()=>{
    await page.goto(`${base}/seminars/${event.id}/participants`);await expect(kanaBar()).toBeVisible();for(const label of ['あ','か','さ','た','な','は','ま','や','ら','わ'])await expect(kanaBar().getByRole('button',{name:label,exact:true})).toBeVisible();
    await kanaBar().getByRole('button',{name:'か',exact:true}).click();await expect(page.getByText('該当：5名 ／ 名簿全体：32名',{exact:true})).toBeVisible();await page.getByLabel('氏名・メール・電話番号で検索',{exact:true}).fill('ｶﾞﾄｳ');await expect(record(people[2].name)).toBeVisible();
    await page.getByLabel('入金状態で絞り込み',{exact:true}).selectOption('paid');await expect(page.getByText('該当：2名 ／ 名簿全体：32名',{exact:true})).toBeVisible();await page.getByRole('button',{name:'絞り込みを解除',exact:true}).click();await page.getByRole('button',{name:'検索をクリア',exact:true}).click();await kanaBar().getByRole('button',{name:'読み未登録',exact:true}).click();await expect(record(people[0].name)).toBeVisible();
    await record(people[0].name).getByRole('button',{name:'詳細',exact:true}).click();await page.getByRole('dialog',{name:'参加者の詳細',exact:true}).getByRole('button',{name:'読み方を登録・編集',exact:true}).click();const editor=page.getByRole('dialog',{name:'参加者の読み方を登録',exact:true});await editor.getByLabel('読み方（任意）',{exact:true}).fill('アオキ テスト');await editor.getByRole('button',{name:'読み方を保存',exact:true}).click();await expect(editor).toHaveCount(0);await expect(record(people[0].name)).toHaveCount(0);await kanaBar().getByRole('button',{name:'あ',exact:true}).click();await expect(record(people[0].name)).toContainText('あおき てすと');assert.equal(db.prepare('SELECT name_kana FROM participants WHERE id=?').get(people[0].id).name_kana,'あおき てすと');
    await layout('読み方ボタンと名簿');await screenshot('kana-roster');
  });
  await step('絞り込み結果のPDFと、逆順・ページ/全件のPDFが表示順と一致し印刷ダイアログを直接呼ばない',async()=>{
    await kanaBar().getByRole('button',{name:'か',exact:true}).click();await page.evaluate(()=>{window.__listPrintCalls=0;window.print=()=>{window.__listPrintCalls++;};});await page.getByRole('button',{name:'印刷・PDF出力',exact:true}).click();let result=await downloadPdf(5,'kana-filtered-pdf');assert.ok(result.text.includes('出力参加者003'));assert.ok(!result.text.includes('出力参加者001'));assert.ok(!result.text.includes('kana3@example.invalid'));await result.dialog.getByRole('button',{name:'閉じる',exact:true}).click();
    await kanaBar().getByRole('button',{name:'すべて',exact:true}).click();await page.getByLabel('並びの向き',{exact:true}).selectOption('desc');await page.getByLabel('1ページの人数',{exact:true}).selectOption('25');await page.getByRole('button',{name:'印刷・PDF出力',exact:true}).click();const dialog=page.getByRole('dialog',{name:'参加者名簿の印刷・PDF出力',exact:true});await dialog.getByLabel('出力範囲',{exact:true}).selectOption('page');result=await downloadPdf(25,'kana-page-pdf');assert.ok(result.text.includes('出力参加者032'));assert.ok(!result.text.includes('出力参加者001'));await dialog.getByLabel('出力範囲',{exact:true}).selectOption('all');for(const label of ['請求額','実入金額','差額','領収書番号'])await dialog.getByRole('checkbox',{name:label,exact:true}).check();result=await downloadPdf(32,'kana-all-pdf');assert.ok(result.text.includes('出力参加者001'));assert.ok(result.text.indexOf('出力参加者032')<result.text.indexOf('出力参加者001'));assert.ok(result.text.includes('8,800'));assert.ok(result.text.includes('過入金'));assert.equal(await page.evaluate(()=>window.__listPrintCalls),0);await dialog.getByRole('button',{name:'閉じる',exact:true}).click();
  });
  await step('出力APIの認証・イベント範囲・古い表示の拒否と、受付モードの読み絞り込み/PDF',async()=>{
    const guest=await context.browser().newContext();try{assert.equal((await guest.request.post(endpoint+'/participants/export',{headers,data:{}})).status(),401);}finally{await guest.close();}
    const bad={source:'roster',columns:['name'],rows:[{id:people[0].id,cells:['古い表示']}],caption:'架空確認'};assert.equal((await page.request.post(endpoint+'/participants/export',{headers,data:bad})).status(),409);assert.equal((await page.request.post(endpoint+'/participants/export',{headers:{Origin:'https://wrong.example.invalid'},data:bad})).status(),403);
    assert.equal((await page.request.post(endpoint+'/participants/export',{headers,data:{...bad,rows:[{id:999999,cells:['x']}]}})).status(),409);
    assert.equal((await page.request.patch(`${endpoint}/participants/${people[0].id}`,{headers,data:{name_kana:'かくう',expected_name_kana:'もとの よみ'}})).status(),409);
    assert.equal((await page.request.patch(`${endpoint}/participants/${people[0].id}`,{headers,data:{name_kana:'あおき てすと',expected_name_kana:'あおき てすと'}})).status(),200);
    await page.getByRole('link',{name:'当日の受付モードを開く',exact:true}).click();await expect(page.getByRole('heading',{name:'当日の受付モード',exact:true})).toBeVisible();await kanaBar().getByRole('button',{name:'か',exact:true}).click();await expect(record(people[2].name,true)).toBeVisible();await page.getByRole('button',{name:'印刷・PDF出力',exact:true}).click();const dialog=page.getByRole('dialog',{name:'参加者名簿の印刷・PDF出力',exact:true});await expect(dialog.getByRole('checkbox',{name:'実入金額',exact:true})).toHaveCount(0);const result=await downloadPdf(5,'kana-check-in-pdf');assert.ok(result.text.includes('出力参加者003'));await dialog.getByRole('button',{name:'閉じる',exact:true}).click();await layout('受付モードの読み方絞り込み');await screenshot('kana-check-in');
    const after=snapshot();for(const table of tables)if(table==='participants'){const strip=rows=>rows.map(({name_kana,updated_at,...rest})=>{void name_kana;void updated_at;return rest;});assert.deepEqual(strip(after[table]),strip(before[table]));}else assert.deepEqual(after[table],before[table],table);
  });
}
for(const [name,viewport] of [['kana-export-desktop',{width:1280,height:900}],['kana-export-mobile',{width:390,height:844}],['kana-export-narrow',{width:320,height:700}]]){
  await test(name+': kana filters and roster PDF export',{timeout:120000},()=>harness(name,viewport,kanaExportFlow));
}

async function lunchListFlow({page,db,password,step,layout,screenshot}) {
  await login(page,password);await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  const headers={Origin:base},dates=['2027-06-01','2027-06-08'];
  const created=await page.request.post(base+'/api/seminars',{headers,data:{name:'【架空】昼食一覧の確認',event_type:'SEMINAR',occurrence_type:'MULTIPLE',dates}});assert.equal(created.status(),201,await created.text());
  const event=await created.json(),url=`${base}/api/seminars/${event.id}/lunch`;
  const order=async(extra)=>{const r=await page.request.post(url,{headers,data:{date:dates[0],target:'LECTURER',target_details:'架空の内訳',quantity:2,unit_price:1000,additional_cost:0,shop_name:'【架空】お弁当店',shop_contact:'架空連絡先090-0000-0000',menu:'架空カレー',notes:'架空の備考',status:'PLANNED',schedule:dates,...extra}});assert.equal(r.status(),201,await r.text());return (await r.json()).plan;};
  const mixed=await order({targets:['LECTURER','SUPPORT'],quantities:{LECTURER:2,SUPPORT:3},quantity:5,additional_cost:500,status:'ORDERED'});
  const later=await order({date:dates[1],shop_name:'【架空】別のお店',quantity:0,unit_price:0});
  await order({date:null,quantity:null,unit_price:null,status:'UNDECIDED'});
  await order({quantity:100,status:'CANCELLED'});
  const pr=await page.request.post(`${base}/api/seminars/${event.id}/participants`,{headers,data:{name:'【架空】領収書保持確認',role:'dentist',email:'lunch-check@example.invalid',payment_method:'bank_transfer',payment_status:'paid',amount_due:8000,paid_amount:8800}});assert.equal(pr.status(),201,await pr.text());const person=await pr.json();assert.equal((await page.request.post(`${base}/api/seminars/${event.id}/participants/${person.id}/receipt`,{headers})).status(),200);await page.request.get(`${base}/api/seminars/${event.id}/participant-mail`);
  const tables=['participants','participant_receipts','participant_receipt_name_revisions','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','event_tasks'];
  const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));const unchanged=snapshot();
  const list=page.getByRole('region',{name:'昼食の手配一覧',exact:true}),total=page.getByRole('region',{name:'表示中の昼食の合計',exact:true}),record=id=>page.getByRole('article',{name:`昼食の手配 ${id}`,exact:true});
  await step('日付・店舗・対象・食数・費用・状態の簡易一覧と、未知の食数・無料・中止を正しく表示',async()=>{
    await page.goto(`${base}/seminars/${event.id}/lunch`);await expect(list.getByRole('article')).toHaveCount(4);await expect(total).toContainText('5食');await expect(total).toContainText('¥5,500');await expect(total).toContainText('食数未定：1件');await expect(total).toContainText('費用未定：1件');
    const rows=list.getByRole('article');assert.deepEqual(await rows.evaluateAll(els=>els.map(e=>e.getAttribute('aria-label'))),[mixed.id,mixed.id+3,later.id,mixed.id+2].map(id=>`昼食の手配 ${id}`));
    await expect(record(later.id)).toContainText('0食');await expect(record(later.id)).toContainText('¥0');assert.equal(await list.locator('details[open]').count(),0);
    await record(mixed.id).getByText('詳細',{exact:true}).click();await expect(record(mixed.id).getByText('架空連絡先090-0000-0000',{exact:true})).toBeVisible();await expect(record(mixed.id)).toContainText('サポートメンバー：3個');await layout('昼食の詳細');await screenshot('lunch-detail');await record(mixed.id).getByText('詳細',{exact:true}).click();await layout('昼食の簡易一覧');await screenshot('lunch-list');
  });
  await step('日付・対象・状態・店舗のAND絞り込み、0件と解除、注文全体の集計と失敗後の表示保持',async()=>{
    await page.getByLabel('対象で絞り込み',{exact:true}).selectOption('SUPPORT');await page.getByLabel('日付で絞り込み',{exact:true}).selectOption(dates[0]);await page.getByLabel('手配状態で絞り込み',{exact:true}).selectOption('ORDERED');await page.getByLabel('お店・メニューで検索',{exact:true}).fill('お弁当 カレー');await expect(list.getByRole('article')).toHaveCount(1);await expect(total).toContainText('5食');await expect(total).toContainText('¥5,500');
    await page.getByLabel('手配状態で絞り込み',{exact:true}).selectOption('PLANNED');await expect(page.getByText('条件に一致する手配はありません。絞り込みを解除して確認できます。',{exact:true})).toBeVisible();await page.getByRole('button',{name:'絞り込みを解除',exact:true}).click();await expect(list.getByRole('article')).toHaveCount(4);
    await page.getByLabel('日付で絞り込み',{exact:true}).selectOption('UNSET');await expect(list.getByRole('article')).toHaveCount(1);await expect(list).toContainText('日程未定');await page.getByRole('button',{name:'絞り込みを解除',exact:true}).click();
    await page.route(url,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'架空の読込失敗'})}),{times:1});await page.getByRole('button',{name:'最新情報を取得',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'架空の読込失敗'})).toContainText('前回取得した内容');await expect(list.getByRole('article')).toHaveCount(4);await page.getByRole('button',{name:'最新情報を取得',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'架空の読込失敗'})).toHaveCount(0);assert.deepEqual(snapshot(),unchanged);await screenshot('lunch-filters');
  });
  await step('既存の編集・中止保存と変更前後の履歴、旧日程と保存失敗の入力保持',async()=>{
    await record(mixed.id).getByRole('button',{name:'編集',exact:true}).click();const editor=page.getByRole('form',{name:'昼食の手配編集',exact:true});await expect(editor.getByLabel('お店・注文先',{exact:true})).toHaveValue('【架空】お弁当店');await editor.getByLabel('手配状態',{exact:true}).selectOption('CANCELLED');
    await page.route(url+'/'+mixed.id,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'架空の保存失敗'})}),{times:1});await editor.getByRole('button',{name:'保存する',exact:true}).click();await expect(editor.getByRole('alert')).toContainText('架空の保存失敗');await expect(editor.getByLabel('手配状態',{exact:true})).toHaveValue('CANCELLED');await editor.getByRole('button',{name:'保存する',exact:true}).click();await expect(editor).toHaveCount(0);await expect(record(mixed.id).locator('[data-status="CANCELLED"]')).toBeVisible();await expect(total).toContainText('0食');await expect(total).toContainText('¥0');
    await page.getByText('変更履歴（直近100件）',{exact:true}).click();const history=page.locator('details').filter({has:page.locator('summary').getByText('変更履歴（直近100件）',{exact:true})});const latest=history.locator('li').first();await expect(latest).toContainText('変更前');await expect(latest).toContainText('注文済み');await expect(latest).toContainText('変更後');await expect(latest).toContainText('中止');await expect(history).toContainText('過去の履歴に保存されていない');assert.ok(!(await latest.innerText()).includes('架空連絡先'));
    db.prepare('UPDATE seminars SET dates=? WHERE id=?').run(JSON.stringify(['2027-07-01']),event.id);await page.getByRole('button',{name:'最新情報を取得',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'旧日程の手配が残っています'})).toBeVisible();await page.getByLabel('日付で絞り込み',{exact:true}).selectOption(dates[1]);await expect(record(later.id)).toContainText('2027-06-08（旧日程）');assert.deepEqual(snapshot(),unchanged);await layout('昼食の旧日程');await screenshot('lunch-history');
  });
}
for(const [name,viewport] of [['lunch-list-desktop',{width:1280,height:900}],['lunch-list-mobile',{width:390,height:844}],['lunch-list-narrow',{width:320,height:700}]]){
  await test(name+': lunch overview filters and unchanged operations',{timeout:120000},()=>harness(name,viewport,lunchListFlow));
}


async function backupStatusFlow({page,context,db,password,step,layout,screenshot,directory}) {
  await login(page,password);await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  const headers={Origin:base},secret=remember(randomBytes(32).toString('hex'));
  writeFileSync(join(directory,'verification.json'),JSON.stringify({kind:'smile-verification',version:1}));
  const event=await (await page.request.post(base+'/api/seminars',{headers,data:{name:'【架空】バックアップ確認',event_type:'SEMINAR',occurrence_type:'SINGLE',dates:['2027-06-01']}})).json();
  const person=await (await page.request.post(`${base}/api/seminars/${event.id}/participants`,{headers,data:{name:'【架空】バックアップ対象',role:'dentist',email:'backup@example.invalid',payment_status:'paid',payment_method:'bank_transfer',amount_due:8000,paid_amount:8800}})).json();
  assert.equal((await page.request.post(`${base}/api/seminars/${event.id}/participants/${person.id}/receipt`,{headers})).status(),200);
  const parent=join(directory,'..','.review-backups'),copy=join(parent,'lunch-list-AbCdEf'),broken=join(parent,'old-copy-AbCdEf');mkdirSync(copy,{recursive:true});mkdirSync(broken);
  await db.backup(join(copy,'seminars.db'));const savedCopy=new Database(join(copy,'seminars.db'),{readonly:true,fileMustExist:true});assert.equal(savedCopy.pragma('integrity_check',{simple:true}),'ok');savedCopy.close();assert.equal(statSync(join(copy,'seminars.db-wal')).size,0);assert.ok(statSync(join(copy,'seminars.db-shm')).size>0);writeFileSync(join(copy,'runtime.json'),JSON.stringify({mfa_key:secret}));writeFileSync(join(copy,'verification.json'),JSON.stringify({kind:'smile-verification'}));
  writeFileSync(join(broken,'seminars.db'),'Not a valid database');writeFileSync(join(broken,'verification.json'),'{}');
  const allRows=()=>Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'auth_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({name})=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]));const before=allRows();
  const files=()=>Object.fromEntries(readdirSync(parent,{recursive:true}).filter(n=>statSync(join(parent,n)).isFile()).map(n=>[n,createHash('sha256').update(readFileSync(join(parent,n))).digest('hex')]));const original=files();
  const record=id=>page.getByRole('article',{name:`コピー ${id}`,exact:true});
  await step('設定とメニューから保存先・コピー・ファイル有無を確認し、未確認と読取済みを区別',async()=>{
    await page.goto(base+'/settings');await page.getByRole('region',{name:'バックアップ',exact:true}).getByRole('link',{name:'バックアップの確認',exact:true}).click();await expect(page.getByRole('heading',{name:'バックアップの確認',exact:true})).toBeVisible();const menuButton=page.getByRole('button',{name:'システムメニューを開く',exact:true});if(await menuButton.isVisible())await menuButton.click();await page.getByRole('navigation',{name:'システムメニュー',exact:true}).getByRole('link',{name:'バックアップの確認',exact:true}).click();await expect(record('lunch-list-AbCdEf')).toContainText('内容は未確認');await expect(record('old-copy-AbCdEf')).toContainText('なし');
    await record('lunch-list-AbCdEf').getByRole('button',{name:'読み取り確認',exact:true}).click();const result=record('lunch-list-AbCdEf').getByRole('region',{name:'コピーの読み取り確認結果',exact:true});await expect(result).toContainText('読取確認済み');await expect(result).toContainText('形式確認済み');await expect(result).toContainText('発行済み領収書');await expect(result).toContainText('復元テストは行っていません');assert.ok(!(await page.locator('body').innerText()).includes(secret));await layout('バックアップ確認');await screenshot('backup-status');
  });
  await step('認証・同一Origin・不正パス・古い版を拒否し、破損と不足を要確認に表示',async()=>{
    const guest=await context.browser().newContext();try{assert.equal((await guest.request.get(base+'/api/backups')).status(),401);assert.equal((await guest.request.post(base+'/api/backups',{headers,data:{}})).status(),401);}finally{await guest.close();}
    const listed=await page.request.get(base+'/api/backups');assert.equal(listed.headers()['cache-control'],'no-store');const body=await listed.json(),row=body.items.find(x=>x.id==='lunch-list-AbCdEf');assert.ok(!JSON.stringify(body).includes(secret));
    assert.equal((await page.request.post(base+'/api/backups',{headers:{Origin:'https://wrong.example.invalid'},data:{id:row.id,version:row.version}})).status(),403);
    assert.equal((await page.request.post(base+'/api/backups',{headers,data:{id:'../../verification',version:row.version}})).status(),400);assert.equal((await page.request.post(base+'/api/backups',{headers,data:{id:row.id,version:row.version,path:'/etc/passwd'}})).status(),400);
    await record('old-copy-AbCdEf').getByRole('button',{name:'読み取り確認',exact:true}).click();await expect(record('old-copy-AbCdEf').getByRole('region',{name:'コピーの読み取り確認結果',exact:true})).toContainText('要確認');await screenshot('backup-incomplete');
    writeFileSync(join(copy,'runtime.json'),'{}');await record(row.id).getByRole('button',{name:'読み取り確認',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'コピーの内容が変わっています'})).toBeVisible();await expect(record(row.id).getByRole('region',{name:'コピーの読み取り確認結果',exact:true})).toHaveCount(0);writeFileSync(join(copy,'runtime.json'),JSON.stringify({mfa_key:secret}));
    await page.getByRole('button',{name:'一覧を更新',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'コピーの内容が変わっています'})).toHaveCount(0);await expect(record(row.id)).toContainText('内容は未確認');
  });
  await step('再取得失敗で前回表示を維持し、空一覧と未対応環境を区別、元データ・コピー・領収書を保持',async()=>{
    await page.route(base+'/api/backups',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'架空の取得失敗'})}),{times:1});await page.getByRole('button',{name:'一覧を更新',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'架空の取得失敗'})).toContainText('前回取得');await expect(record('lunch-list-AbCdEf')).toBeVisible();assert.deepEqual(files(),original);assert.deepEqual(allRows(),before);
    rmSync(copy,{recursive:true});rmSync(broken,{recursive:true});await page.getByRole('button',{name:'一覧を更新',exact:true}).click();await expect(page.getByText('更新前のコピーは見つかりませんでした。この表示だけでは、別の保存先にバックアップがあるかは判断できません。',{exact:true})).toBeVisible();
    rmSync(join(directory,'verification.json'));await page.getByRole('button',{name:'一覧を更新',exact:true}).click();await expect(page.getByRole('heading',{name:'この環境の保存先は未対応です',exact:true})).toBeVisible();assert.deepEqual(allRows(),before);await layout('バックアップ未対応');
  });
}
for(const [name,viewport] of [['backup-status-desktop',{width:1280,height:900}],['backup-status-mobile',{width:390,height:844}],['backup-status-narrow',{width:320,height:700}]]){
  await test(name+': read-only updater backup confirmation',{timeout:120000},()=>harness(name,viewport,backupStatusFlow,true,{SMILE_VERIFICATION_MODE:'1'}));
}

async function mailHubFlow({page,context,db,password,step,layout,screenshot}){
 await login(page,password);await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();const headers={Origin:base};
 const event=await(await page.request.post(base+'/api/seminars',{headers,data:{name:'【架空】メール用途の確認',event_type:'SEMINAR',occurrence_type:'SINGLE',dates:['2027-06-01'],lecturer_name:'【架空】講師A'}})).json(),endpoint=`${base}/api/seminars/${event.id}`,people=[];
 for(let i=0;i<4;i++){const response=await page.request.post(endpoint+'/participants',{headers,data:{name:['【架空】入金済み参加者','【架空】未入金参加者','【架空】キャンセル参加者','【架空】待機参加者'][i],role:'dentist',email:`mail${i}@example.invalid`,payment_status:i===1?'unpaid':'paid',payment_method:'bank_transfer',amount_due:8000,paid_amount:i===1?null:8800}});assert.equal(response.status(),201);people.push(await response.json());}
 db.prepare("UPDATE participant_reception SET status='confirmed' WHERE participant_id=?").run(people[0].id);db.prepare("UPDATE participant_reception SET status='cancelled' WHERE participant_id=?").run(people[2].id);db.prepare("UPDATE participant_reception SET status='waitlisted' WHERE participant_id=?").run(people[3].id);
 assert.equal((await page.request.post(`${endpoint}/participants/${people[0].id}/receipt`,{headers})).status(),200);await page.request.get(endpoint+'/participant-mail');
 const memberResponse=await page.request.post(base+'/api/society-members',{headers,data:{name:'【架空】資料案内メンバー',role:'SOCIETY_SUPPORT',active:true}});assert.equal(memberResponse.status(),201);const member=await memberResponse.json();db.prepare('UPDATE society_members SET active=0 WHERE id!=?').run(member.id);
 const tables=['seminars','participants','participant_receipts','participant_receipt_name_revisions','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','event_tasks','society_members'];const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));const before=snapshot();
 let original,lecture;
 const form=page.getByRole('form',{name:'用途別メールの下書き',exact:true}),materials=()=>page.getByRole('button',{name:/配布資料について/}),lecturer=()=>page.getByRole('button',{name:/講師への連絡/});
 await step('イベントのメール送信タブから用途を選び、入金済みかつ取消/待機外だけを候補に表示',async()=>{
  await page.goto(`${base}/seminars/${event.id}`);await page.getByRole('navigation',{name:'イベントメニュー',exact:true}).getByRole('link',{name:'メール送信',exact:true}).click();await expect(page.getByRole('heading',{name:'メール送信',exact:true})).toBeVisible();await materials().click();const select=form.getByLabel('配布資料の宛先候補',{exact:true});assert.deepEqual(await select.locator('option').evaluateAll(options=>options.map(o=>o.value)),['',String(people[0].id)]);
  await select.selectOption(String(people[0].id));await expect(form.getByLabel('宛先メールアドレス',{exact:true})).toHaveValue('mail0@example.invalid');await form.getByLabel('資料の案内URL',{exact:true}).fill('https://example.invalid/handout');page.once('dialog',d=>d.accept());await form.getByRole('button',{name:'宛名・案内URLを基本文に反映',exact:true}).click();await expect(form.getByLabel('下書きの本文',{exact:true})).toHaveValue(/https:\/\/example.invalid\/handout/);
  await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('status')).toContainText('メールは送信していません');original=db.prepare('SELECT id,version FROM event_mail_drafts').get();await form.getByRole('button',{name:'文面を確認',exact:true}).click();const preview=page.getByRole('region',{name:'下書きの文面確認',exact:true});await expect(preview).toContainText('mail0@example.invalid');await expect(preview).toContainText('https://example.invalid/handout');await expect(preview.getByRole('button',{name:'この内容で送信',exact:true})).toHaveCount(0);await layout('資料メールの文面確認');await screenshot('mail-materials-preview');await preview.getByRole('button',{name:'文面に戻る',exact:true}).click();assert.deepEqual(snapshot(),before);
 });
 await step('研究会メンバーも選択でき、メールを推測せず下書きを別保存し、未保存変更は切替前に確認',async()=>{
  await materials().click();await form.getByLabel('配布資料の宛先区分',{exact:true}).selectOption('member');await form.getByLabel('配布資料の宛先候補',{exact:true}).selectOption(String(member.id));await expect(form.getByLabel('メールの宛名',{exact:true})).toHaveValue('【架空】資料案内メンバー');await expect(form.getByLabel('宛先メールアドレス',{exact:true})).toHaveValue('');
  await form.getByLabel('宛先メールアドレス',{exact:true}).fill('member@example.invalid');await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('button',{name:'自分の下書き（2）',exact:true})).toBeVisible();await form.getByLabel('下書きの本文',{exact:true}).fill('研究会メンバー向けの未保存文面');page.once('dialog',d=>d.dismiss());await lecturer().click();await expect(form.getByLabel('下書きの本文',{exact:true})).toHaveValue('研究会メンバー向けの未保存文面');
  page.once('dialog',d=>d.accept());await lecturer().click();await form.getByLabel('講師名の候補',{exact:true}).selectOption('【架空】講師A');await expect(form.getByLabel('宛先メールアドレス',{exact:true})).toHaveValue('');await form.getByLabel('宛先メールアドレス',{exact:true}).fill('lecturer@example.invalid');await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('button',{name:'自分の下書き（3）',exact:true})).toBeVisible();lecture=db.prepare('SELECT id,version FROM event_mail_drafts ORDER BY id DESC LIMIT 1').get();assert.notEqual(lecture.id,original.id);await layout('講師への連絡');await screenshot('mail-lecturer');
  await page.getByRole('button',{name:'自分の下書き（3）',exact:true}).click();const list=page.getByRole('region',{name:'自分のメール下書き',exact:true});await expect(list.getByRole('article')).toHaveCount(3);await list.getByRole('article').filter({hasText:'mail0@example.invalid'}).getByRole('button',{name:'開く',exact:true}).click();await expect(form.getByLabel('宛先メールアドレス',{exact:true})).toHaveValue('mail0@example.invalid');await expect(form.getByLabel('下書きの本文',{exact:true})).toHaveValue(/https:\/\/example.invalid\/handout/);assert.deepEqual(snapshot(),before);
 });
 await step('保存失敗の入力保持・更新競合・範囲/送信元/未知操作の拒否と、履歴や入金情報の保持',async()=>{
  const guest=await context.browser().newContext();try{assert.equal((await guest.request.get(endpoint+'/mail')).status(),401);}finally{await guest.close();}
  const hub=await(await page.request.get(endpoint+'/mail')).json(),saved=hub.drafts.find(p=>p.id===original.id),{id:unused,version,updated_at,...fields}=saved;void unused;void updated_at;
  assert.equal((await page.request.post(endpoint+'/mail',{headers:{Origin:'https://wrong.example.invalid'},data:fields})).status(),403);assert.equal((await page.request.post(endpoint+'/mail',{headers,data:{action:'send'}})).status(),400);assert.equal((await page.request.get(`${base}/api/seminars/${event.id+999}/mail/${original.id}`)).status(),404);
  await form.getByLabel('下書きの本文',{exact:true}).fill('失敗しても保持する入力');await page.route(endpoint+'/mail/'+original.id,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'架空の下書き保存失敗'})}),{times:1});await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'架空の下書き保存失敗'})).toBeVisible();await expect(form.getByLabel('下書きの本文',{exact:true})).toHaveValue('失敗しても保持する入力');
  assert.equal((await page.request.patch(endpoint+'/mail/'+original.id,{headers,data:{...fields,version,body:'別タブから更新した本文'}})).status(),200);await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'別の操作で下書きが更新'})).toBeVisible();await expect(form.getByLabel('下書きの本文',{exact:true})).toHaveValue('失敗しても保持する入力');
  await page.getByRole('button',{name:'最新情報を取得',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'別の操作で下書きが更新'})).toHaveCount(0);page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'自分の下書き（3）',exact:true}).click();const list=page.getByRole('region',{name:'自分のメール下書き',exact:true});await list.getByRole('article').filter({hasText:'mail0@example.invalid'}).getByRole('button',{name:'開く',exact:true}).click();await expect(form.getByLabel('下書きの本文',{exact:true})).toHaveValue('別タブから更新した本文');await layout('下書き再読込');await screenshot('mail-drafts-restored');assert.deepEqual(snapshot(),before);
 });
 await step('領収書メールは既存確認へ、自動返信は既存設定へ、送信履歴はイベントに絞って移動',async()=>{
  await form.getByRole('button',{name:'閉じる',exact:true}).click();await page.getByLabel('領収書メールの参加者',{exact:true}).selectOption(String(people[0].id));await page.getByRole('region',{name:'領収書メール',exact:true}).getByRole('link',{name:'領収書メールを確認',exact:true}).click();await expect(page.getByRole('heading',{name:'領収書メールを確認',exact:true})).toBeVisible();await expect(page.getByText(/No\..*8,800/)).toBeVisible();await expect(page.getByRole('button',{name:'この内容で送信',exact:true})).toHaveCount(0);
  await page.getByRole('link',{name:'← 参加者名簿に戻る',exact:true}).click();await page.getByRole('link',{name:'メール送信タブを開く',exact:true}).click();await expect(page.getByRole('heading',{name:'メール送信',exact:true})).toBeVisible();await page.getByRole('link',{name:'自動返信の設定を開く',exact:true}).click();await expect(page).toHaveURL(/#participant-mail$/);await expect(page.getByRole('region',{name:'参加者の自動メール',exact:true})).toBeVisible();await page.getByRole('link',{name:'メール送信タブを開く',exact:true}).click();await page.getByRole('navigation',{name:'メールの画面切替',exact:true}).getByRole('link',{name:'送信履歴',exact:true}).click();await expect(page).toHaveURL(new RegExp('/mail-history\\?event_id='+event.id+'$'));assert.deepEqual(snapshot(),before);
 });
}
for(const [name,viewport] of [['mail-hub-desktop',{width:1280,height:900}],['mail-hub-mobile',{width:390,height:844}],['mail-hub-narrow',{width:320,height:700}]]){
 await test(name+': purposes and private drafts without delivery',{timeout:120000},()=>harness(name,viewport,mailHubFlow,true,{SMILE_VERIFICATION_MODE:'1'}));
}

async function mailGroupFlow({page,db,password,step,layout,screenshot}){
 await login(page,password);await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();const headers={Origin:base};
 const event=await(await page.request.post(base+'/api/seminars',{headers,data:{name:'【架空】全員選択の確認',event_type:'SEMINAR',occurrence_type:'SINGLE',dates:['2027-06-01']}})).json(),endpoint=`${base}/api/seminars/${event.id}`,people=[];
 for(let i=0;i<6;i++){const response=await page.request.post(endpoint+'/participants',{headers,data:{name:`【架空】一括参加者${i+1}`,role:'dentist',email:`group${i}@example.invalid`,payment_status:i===3?'unpaid':'paid',payment_method:'bank_transfer',amount_due:8000,paid_amount:i===3?null:8800}});assert.equal(response.status(),201);people.push(await response.json());}
 db.prepare("UPDATE participants SET email='' WHERE id=?").run(people[2].id);db.prepare("UPDATE participant_reception SET status='cancelled' WHERE participant_id=?").run(people[4].id);db.prepare("UPDATE participant_reception SET status='waitlisted' WHERE participant_id=?").run(people[5].id);
 const members=[];for(let i=0;i<2;i++){const r=await page.request.post(base+'/api/society-members',{headers,data:{name:`【架空】一括メンバー${i+1}`,role:'SOCIETY_SUPPORT',active:true}});assert.equal(r.status(),201);members.push(await r.json());}db.prepare('UPDATE society_members SET active=0 WHERE id NOT IN (?,?)').run(members[0].id,members[1].id);
 const tables=['seminars','participants','participant_reception','society_members','outbound_mail_history','participant_mail_outbox','participant_receipts'];const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));const before=snapshot();
 const form=page.getByRole('form',{name:'用途別メールの下書き',exact:true}),group=page.getByRole('region',{name:'一括宛先の一覧',exact:true});let saved;
 await step('検索で絞った後も入金済み全員を選択し、未入金・取消・待機は除外して人数と未入力を表示',async()=>{
  await page.goto(`${base}/seminars/${event.id}/mail`);await page.getByRole('button',{name:/配布資料について/}).click();await form.getByLabel('宛先候補を検索',{exact:true}).fill('一括参加者1');await form.getByRole('button',{name:'入金済みの参加者全員を選択',exact:true}).click();await expect(group).toContainText('選択中：3名');await expect(group).toContainText('メール未入力：1名');await expect(group.getByRole('textbox')).toHaveCount(3);await expect(group).not.toContainText('一括参加者4');await expect(form.getByLabel('下書きの本文',{exact:true})).toHaveValue(/^参加者の皆様\n/);
  await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('status')).toContainText('メールは送信していません');saved=db.prepare('SELECT id,version FROM event_mail_drafts').get();await form.getByRole('button',{name:'文面を確認',exact:true}).click();await expect(page.locator('p[role=alert]')).toContainText('メール未入力');assert.deepEqual(snapshot(),before);
 });
 await step('重複の確認・個別除外・全員再選択と編集取消を扱い、共通文面に宛先一覧をコピーしない',async()=>{
  const third=group.getByLabel('一括宛先 【架空】一括参加者3',{exact:true});await third.fill('GROUP0@example.invalid');await expect(group).toContainText('同じメールの重複：1件');await form.getByRole('button',{name:'文面を確認',exact:true}).click();await expect(page.locator('p[role=alert]')).toContainText('重複');await third.fill('fixed@example.invalid');await group.getByRole('button',{name:'【架空】一括参加者2を対象から外す',exact:true}).click();await expect(group).toContainText('選択中：2名');
  page.once('dialog',d=>d.dismiss());await form.getByRole('button',{name:'入金済みの参加者全員を選択',exact:true}).click();await expect(group).toContainText('選択中：2名');page.once('dialog',d=>d.accept());await form.getByRole('button',{name:'入金済みの参加者全員を選択',exact:true}).click();await expect(group).toContainText('選択中：3名');await expect(group.getByLabel('一括宛先 【架空】一括参加者3',{exact:true})).toHaveValue('fixed@example.invalid');
  await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('status')).toContainText('下書きを保存しました');await form.getByRole('button',{name:'文面を確認',exact:true}).click();const preview=page.getByRole('region',{name:'下書きの文面確認',exact:true});await expect(preview).toContainText('一括選択：3名');await expect(preview).toContainText('fixed@example.invalid');await expect(preview.getByRole('button',{name:'この内容で送信',exact:true})).toHaveCount(0);await layout('全員選択の文面確認');await screenshot('mail-group-preview');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__copiedGroup=text;}}}));await preview.getByRole('button',{name:'共通文面をコピー',exact:true}).click();await expect(page.getByRole('status')).toContainText('宛先一覧は含めていません');const copied=await page.evaluate(()=>window.__copiedGroup);assert.ok(copied.includes('参加者の皆様'));assert.ok(!copied.includes('@example.invalid'));
  await page.reload();await page.getByRole('button',{name:'自分の下書き（1）',exact:true}).click();await page.getByRole('button',{name:'開く',exact:true}).click();await expect(group).toContainText('選択中：3名');await expect(group.getByLabel('一括宛先 【架空】一括参加者3',{exact:true})).toHaveValue('fixed@example.invalid');assert.deepEqual(snapshot(),before);
 });
 await step('研究会メンバー全員を選び、各メール入力・空欄の途中保存・再表示を行って名簿は変更しない',async()=>{
  await page.getByRole('button',{name:/配布資料について/}).click();await form.getByLabel('配布資料の宛先区分',{exact:true}).selectOption('member');await form.getByRole('button',{name:'研究会メンバー全員を選択',exact:true}).click();await expect(group).toContainText('選択中：2名');await expect(group).toContainText('メール未入力：2名');await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('button',{name:'自分の下書き（2）',exact:true})).toBeVisible();
  await group.getByLabel('一括宛先 【架空】一括メンバー1',{exact:true}).fill('member1@example.invalid');await group.getByLabel('一括宛先 【架空】一括メンバー2',{exact:true}).fill('member2@example.invalid');await page.route(endpoint+'/mail/*',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'架空の一括下書き保存失敗'})}),{times:1});await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.locator('p[role=alert]')).toContainText('架空の一括下書き保存失敗');await expect(group.getByLabel('一括宛先 【架空】一括メンバー2',{exact:true})).toHaveValue('member2@example.invalid');await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('status')).toContainText('下書きを保存しました');await layout('研究会メンバー全員の宛先入力');await screenshot('mail-group-members');
  await page.reload();await page.getByRole('button',{name:'自分の下書き（2）',exact:true}).click();const card=page.getByRole('article').filter({hasText:'研究会メンバー ／ 一括選択 2名'});await card.getByRole('button',{name:'開く',exact:true}).click();await expect(group.getByLabel('一括宛先 【架空】一括メンバー1',{exact:true})).toHaveValue('member1@example.invalid');await form.getByRole('button',{name:'文面を確認',exact:true}).click();await expect(page.getByRole('region',{name:'下書きの文面確認',exact:true})).toContainText('一括選択：2名');assert.deepEqual(snapshot(),before);
 });
 await step('保存時の対象状態を再確認し、対象外の人を勝手に送信先へ残さず下書きを保持する',async()=>{
  await page.getByRole('button',{name:'自分の下書き（2）',exact:true}).click();await page.getByRole('article').filter({hasText:'入金済み参加者 ／ 一括選択 3名'}).getByRole('button',{name:'開く',exact:true}).click();const current=db.prepare('SELECT version FROM event_mail_drafts WHERE id=?').get(saved.id);db.prepare("UPDATE participants SET payment_status='unpaid' WHERE id=?").run(people[0].id);const afterExternalChange=snapshot();await form.getByLabel('下書きの本文',{exact:true}).fill('対象変更後も消さない本文');await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.locator('p[role=alert]')).toContainText('現在の対象外');await expect(form.getByLabel('下書きの本文',{exact:true})).toHaveValue('対象変更後も消さない本文');assert.equal(db.prepare('SELECT version FROM event_mail_drafts WHERE id=?').get(saved.id).version,current.version);
  await page.getByRole('button',{name:'最新情報を取得',exact:true}).click();await expect(group).toContainText('対象外になった人：1名');await group.getByRole('button',{name:'【架空】一括参加者1を対象から外す',exact:true}).click();await form.getByRole('button',{name:'下書きを保存',exact:true}).click();await expect(page.getByRole('status')).toContainText('下書きを保存しました');assert.deepEqual(snapshot(),afterExternalChange);
 });
}
for(const [name,viewport] of [['mail-group-desktop',{width:1280,height:900}],['mail-group-mobile',{width:390,height:844}],['mail-group-narrow',{width:320,height:700}]]){
 await test(name+': group selection and private drafts without delivery',{timeout:120000},()=>harness(name,viewport,mailGroupFlow,true,{SMILE_VERIFICATION_MODE:'1'}));
}

async function mailPreflightFlow({page,context,db,password,step,layout,screenshot}) {
  await login(page,password);
  await expect(page.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
  const headers={Origin:base};
  const event=await(await page.request.post(base+'/api/seminars',{headers,data:{name:'【架空】送信前チェックの確認',event_type:'SEMINAR',occurrence_type:'SINGLE',dates:['2027-06-01']}})).json();
  const endpoint=`${base}/api/seminars/${event.id}`, people=[], members=[];
  for(let i=0;i<2;i++) {
    const r=await page.request.post(endpoint+'/participants',{headers,data:{name:`【架空】照合参加者${i+1}`,role:'dentist',email:`check${i}@example.invalid`,payment_status:'paid',payment_method:'bank_transfer',amount_due:8000,paid_amount:i===0?8800:8000}});
    assert.equal(r.status(),201);people.push(await r.json());
  }
  assert.equal((await page.request.post(`${endpoint}/participants/${people[0].id}/receipt`,{headers})).status(),200);
  for(let i=0;i<2;i++) {
    const r=await page.request.post(base+'/api/society-members',{headers,data:{name:`【架空】照合メンバー${i+1}`,role:'SOCIETY_SUPPORT',active:true}});
    assert.equal(r.status(),201);members.push(await r.json());
  }
  const fields={purpose:'MATERIALS',recipient_type:'participant',recipient_id:null,recipient_name:'参加者の皆様',to:'',subject:'架空の資料案内',body:'架空データによる確認です。',reference_url:'',recipients:people.map(p=>({id:p.id,name:p.name,to:p.email}))};
  const group=await(await page.request.post(endpoint+'/mail',{headers,data:fields})).json();
  const memberFields={...fields,recipient_type:'member',recipient_name:'研究会メンバーの皆様',recipients:members.map((p,i)=>({id:p.id,name:p.name,to:`member${i}@example.invalid`}))};
  const memberDraft=await(await page.request.post(endpoint+'/mail',{headers,data:memberFields})).json();
  await createAuthStore(db).createUser('another-member@example.invalid',password,'member');
  const tables=['seminars','participants','participant_receipts','participant_receipt_name_revisions','participant_payment_history','participant_reception','participant_reception_history','participant_mail_outbox','outbound_mail_history','event_tasks','society_members','event_mail_drafts'];
  const snapshot=()=>JSON.stringify(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));
  const savedDrafts=()=>JSON.stringify(db.prepare('SELECT * FROM event_mail_drafts ORDER BY id').all());
  let expectedDrafts=savedDrafts();
  await page.goto(`${base}/seminars/${event.id}/mail`);
  await page.getByRole('button',{name:'自分の下書き（2）',exact:true}).click();
  const list=page.getByRole('region',{name:'自分のメール下書き',exact:true});
  const participantCard=list.getByRole('article').filter({hasText:'入金済み参加者 ／ 一括選択 2名'});
  const memberCard=list.getByRole('article').filter({hasText:'研究会メンバー ／ 一括選択 2名'});
  async function check(card,id) {
    const before=snapshot(),url=endpoint+'/mail/'+id+'?check=recipients';
    const response=page.waitForResponse(r=>r.url()===url&&r.request().method()==='GET');
    await card.getByRole('button',{name:'送信前チェック',exact:true}).click();
    const r=await response;assert.equal(r.status(),200);assert.match(r.headers()['cache-control'],/no-store/);
    const report=await r.json();
    await expect(card.getByRole('button',{name:'送信前チェック',exact:true})).toBeEnabled();
    assert.equal(snapshot(),before,'check must preserve business rows and drafts');
    assert.equal(savedDrafts(),expectedDrafts,'check must preserve recipient IDs, body, version and timestamp');
    return report;
  }
  await step('保存した2名をそのまま照合し、名簿・請求入金・領収書・キュー・下書きを保持',async()=>{
    assert.deepEqual((await check(participantCard,group.id)).issues,[]);
    await expect(participantCard).toContainText('保存宛先 2名中、対象外 0名');
    assert.deepEqual((await check(memberCard,memberDraft.id)).issues,[]);
    await expect(memberCard).toContainText('保存宛先 2名中、対象外 0名');
    await layout('送信前チェックの正常結果');
  });
  await step('受付キャンセルを1名と理由付きで検出し、受付確認待ちへ戻すと0名へ再照合',async()=>{
    db.prepare("UPDATE participant_reception SET status='cancelled' WHERE participant_id=?").run(people[1].id);
    let report=await check(participantCard,group.id);assert.equal(report.checked,2);assert.deepEqual(report.issues,[{id:people[1].id,name:people[1].name,reasons:['受付がキャンセル済みです']}]);
    await expect(participantCard).toContainText('対象外 1名');await expect(participantCard).toContainText(people[1].name);await expect(participantCard).toContainText('受付がキャンセル済みです');
    await layout('キャンセルした人と理由の表示');await screenshot('preflight-cancelled');
    db.prepare("UPDATE participant_reception SET status='pending' WHERE participant_id=?").run(people[1].id);
    report=await check(participantCard,group.id);assert.deepEqual(report.issues,[]);await expect(participantCard).toContainText('対象外 0名');await expect(participantCard).not.toContainText('受付がキャンセル済みです');
  });
  await step('入金と受付の複数理由・キャンセル待ち・利用停止を表示し、新規申込を宛先へ自動追加しない',async()=>{
    const r=await page.request.post(endpoint+'/participants',{headers,data:{name:'【架空】保存後の新しい申込',role:'dentist',email:'new@example.invalid',payment_status:'paid',payment_method:'bank_transfer',amount_due:8000,paid_amount:8000}});assert.equal(r.status(),201);
    db.prepare("UPDATE participants SET payment_status='unpaid' WHERE id=?").run(people[1].id);
    db.prepare("UPDATE participant_reception SET status='cancelled' WHERE participant_id=?").run(people[1].id);
    let report=await check(participantCard,group.id);assert.equal(report.checked,2);assert.deepEqual(report.issues[0].reasons,['入金済みではありません','受付がキャンセル済みです']);
    await expect(participantCard).toContainText('入金済みではありません ／ 受付がキャンセル済みです');await layout('複数理由の表示');
    db.prepare("UPDATE participants SET payment_status='paid' WHERE id=?").run(people[1].id);
    db.prepare("UPDATE participant_reception SET status='waitlisted' WHERE participant_id=?").run(people[1].id);
    report=await check(participantCard,group.id);assert.deepEqual(report.issues[0].reasons,['キャンセル待ちです']);
    db.prepare("UPDATE participant_reception SET status='pending' WHERE participant_id=?").run(people[1].id);
    db.prepare('UPDATE society_members SET active=0 WHERE id=?').run(members[1].id);
    report=await check(memberCard,memberDraft.id);assert.equal(report.checked,2);assert.deepEqual(report.issues,[{id:members[1].id,name:members[1].name,reasons:['メンバーの利用が停止されています']}]);
    await expect(memberCard).toContainText('対象外 1名');await expect(memberCard).toContainText('メンバーの利用が停止されています');await layout('メンバーの利用停止の表示');await screenshot('preflight-inactive-member');
    db.prepare('UPDATE society_members SET active=1 WHERE id=?').run(members[1].id);assert.deepEqual((await check(memberCard,memberDraft.id)).issues,[]);
  });
  await step('未認証・別アカウント・別イベントを拒否し、別タブ更新と通信失敗では古い結果を消して再確認を促す',async()=>{
    const guest=await context.browser().newContext();try{assert.equal((await guest.request.get(endpoint+'/mail/'+group.id+'?check=recipients')).status(),401);}finally{await guest.close();}
    const other=await context.browser().newContext();try{
      await other.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
      const p=await other.newPage();await login(p,password,'another-member@example.invalid');await expect(p.getByRole('heading',{name:'イベント一覧',exact:true})).toBeVisible();
      assert.equal((await other.request.get(endpoint+'/mail/'+group.id+'?check=recipients')).status(),404);
    }finally{await other.close();}
    assert.equal((await page.request.get(`${base}/api/seminars/${event.id+999}/mail/${group.id}?check=recipients`)).status(),404);
    const update=await page.request.patch(endpoint+'/mail/'+group.id,{headers,data:{...fields,body:'別タブで更新した本文',version:group.version}});assert.equal(update.status(),200);expectedDrafts=savedDrafts();
    await check(participantCard,group.id);await expect(participantCard).toContainText('下書きが更新されました');await expect(participantCard).not.toContainText('確認時点：');
    await page.getByRole('button',{name:'最新情報を取得',exact:true}).click();await expect(participantCard).not.toContainText('下書きが更新されました');
    assert.deepEqual((await check(participantCard,group.id)).issues,[]);
    const before=snapshot();await page.route(endpoint+'/mail/'+group.id+'?check=recipients',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'架空の照合失敗'})}),{times:1});
    await participantCard.getByRole('button',{name:'送信前チェック',exact:true}).click();await expect(participantCard).toContainText('架空の照合失敗');await expect(participantCard).not.toContainText('確認時点：');assert.equal(snapshot(),before);
    assert.deepEqual((await check(participantCard,group.id)).issues,[]);await expect(participantCard).toContainText('対象外 0名');
  });
  await step('削除済みの参加者も保存した名前で表示し、再読込後も保存宛先2名と領収書を保持',async()=>{
    assert.equal((await page.request.delete(`${endpoint}/participants/${people[1].id}`,{headers})).status(),200);
    const report=await check(participantCard,group.id);assert.deepEqual(report.issues,[{id:people[1].id,name:people[1].name,reasons:['このイベントの参加者名簿に見つかりません']}]);
    await expect(participantCard).toContainText(people[1].name);await expect(participantCard).toContainText('名簿に見つかりません');
    await page.reload();await page.getByRole('button',{name:'自分の下書き（2）',exact:true}).click();await expect(list.getByRole('article')).toHaveCount(2);await expect(participantCard).toContainText('一括選択 2名');
    assert.equal(savedDrafts(),expectedDrafts);const receipt=db.prepare('SELECT amount FROM participant_receipts WHERE participant_id=?').get(people[0].id);assert.equal(receipt.amount,8800);
    const person=db.prepare('SELECT amount_due,paid_amount FROM participants WHERE id=?').get(people[0].id);assert.deepEqual(person,{amount_due:8000,paid_amount:8800});await layout('再読み込み後の下書き');
  });
}
for(const [name,viewport] of [['mail-preflight-desktop',{width:1280,height:900}],['mail-preflight-mobile',{width:390,height:844}],['mail-preflight-narrow',{width:320,height:700}]]) {
  await test(name+': live recipient checks preserve drafts and business records',{timeout:120000},()=>harness(name,viewport,mailPreflightFlow,true,{SMILE_VERIFICATION_MODE:'1'}));
}

async function automaticBackupFlow({ page, context, db, password, step, screenshot, layout, directory, runtimeKey, osTemporaryAlias }) {
  await login(page, password); await expect(page.getByRole('heading', { name: 'イベント一覧', exact: true })).toBeVisible();
  const headers = { Origin: base }, endpoint = base + '/api/backups/automatic';
  writeFileSync(join(directory, 'verification.json'), JSON.stringify({ kind: 'smile-verification', version: 1 }));
  writeFileSync(join(directory, 'runtime.json'), JSON.stringify({ mfa_key: runtimeKey }));
  const event = await (await page.request.post(base + '/api/seminars', { headers, data: { name: '【架空】自動保存の確認', event_type: 'SEMINAR', occurrence_type: 'SINGLE', dates: ['2027-06-01'] } })).json();
  const person = await (await page.request.post(`${base}/api/seminars/${event.id}/participants`, { headers, data: { name: '【架空】復元確認参加者', role: 'dentist', email: 'recovery@example.invalid', payment_status: 'paid', payment_method: 'bank_transfer', amount_due: 8000, paid_amount: 8800 } })).json();
  assert.equal((await page.request.post(`${base}/api/seminars/${event.id}/participants/${person.id}/receipt`, { headers })).status(), 200);
  const { createEventMailStore } = await import('../lib/event-mail.ts'), { emptyEventMail } = await import('../types/event-mail.ts');
  createEventMailStore(db).save(event.id, db.prepare("SELECT id FROM auth_users WHERE email='member@example.invalid'").get().id, { ...emptyEventMail('MATERIALS'), recipient_id: person.id, recipient_name: person.name, to: person.email, subject: '【架空】保存した下書き', body: '送信しない確認文面' });
  const rows = () => Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'auth_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({ name }) => [name, db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all()]));
  const before = rows(), region = page.getByRole('region', { name: '自動バックアップと復元確認', exact: true });
  let worker, saved, stored;
  try {
    await step('未保存と停止状態を表示し、認証とOrigin・指定の検査で任意のファイル操作を拒否', async () => {
      await page.goto(base + '/backups'); await expect(region).toContainText('まだ保存されていません'); await expect(region).toContainText('停止・要確認');
      const guest = await context.browser().newContext(); try { assert.equal((await guest.request.get(endpoint)).status(), 401); assert.equal((await guest.request.post(endpoint, { headers, data: { action: 'save' } })).status(), 401); } finally { await guest.close(); }
      assert.equal((await page.request.post(endpoint, { headers: { Origin: 'https://wrong.example.invalid' }, data: { action: 'save' } })).status(), 403);
      assert.equal((await page.request.post(endpoint, { headers, data: { action: 'save', path: '/tmp' } })).status(), 400);
      assert.equal((await page.request.post(endpoint, { headers, data: { action: 'verify', id: '../../verification', version: 'a'.repeat(64) } })).status(), 400);
      assert.equal((await page.request.get(endpoint)).headers()['cache-control'], 'no-store'); await layout('自動保存未作成');
    });
    await step('ワーカーが自動保存し、全テーブル・領収書・下書き・入金8800円の一時復元を照合', async () => {
      worker = spawn(process.execPath, ['scripts/automatic-backup.mjs'], { env: { ...process.env, SMILE_DATA_DIR: directory, SMILE_AUTOMATIC_BACKUP: '1', SMILE_REVIEW_BACKUP_ROOT: resolve(directory, '../..') + '-backups', SMILE_VERIFICATION_MODE: '1', SMILE_VERIFICATION_EPHEMERAL: '0', ...(osTemporaryAlias ? { TMPDIR: osTemporaryAlias } : {}) }, stdio: 'ignore' });
      for (let i = 0; i < 100; i++) { stored = await (await page.request.get(endpoint)).json(); if (stored.items.length) break; await delay(30); }
      assert.equal(stored.items.length, 1); assert.equal(stored.worker, 'running'); saved = stored.items[0];
      assert.equal(saved.check.counts.receipts, 1); assert.equal(saved.check.counts.drafts, 1); assert.equal(saved.check.paid_total, '8800');
      await region.getByRole('button', { name: '自動保存の一覧を更新', exact: true }).click();
      await expect(region).toContainText('一時復元：照合済み'); await expect(region).toContainText('¥8,800'); await expect(region).toContainText('30日間');
      assert.ok(!(await page.locator('body').innerText()).includes(runtimeKey)); assert.deepEqual(rows(), before);
      await layout('自動保存照合'); await screenshot('automatic-backup-ready');
    });
    await step('再確認と今すぐ保存、再読込後の結果保持、旧コピー表示との区別を確認', async () => {
      await region.getByRole('button', { name: '復元を確認', exact: true }).click(); await expect(region.getByRole('status')).toContainText('照合が完了');
      await region.getByRole('button', { name: '今すぐ保存', exact: true }).click(); await expect(region.getByRole('status')).toContainText('現在のデータを保存');
      await expect(region.getByRole('article')).toHaveCount(2); await page.reload(); await expect(region.getByRole('article')).toHaveCount(2); await expect(region.getByText('一時復元：照合済み', { exact: true })).toHaveCount(2);
      await expect(page.getByRole('heading', { name: '更新前コピーの確認', exact: true })).toBeVisible(); assert.deepEqual(rows(), before); await layout('再読込後の自動保存');
    });
    await step('失敗時に前回の成功を消し、破損コピーの検出と停止表示を確認して業務記録を維持', async () => {
      const target = region.getByRole('article', { name: `自動保存 ${saved.id}`, exact: true });
      await page.route(endpoint, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '架空の復元確認失敗' }) }), { times: 1 });
      await target.getByRole('button', { name: '復元を確認', exact: true }).click(); await expect(region.getByRole('alert')).toContainText('架空の復元確認失敗'); await expect(target).not.toContainText('一時復元：照合済み');
      await target.getByRole('button', { name: '復元を確認', exact: true }).click(); await expect(target).toContainText('一時復元：照合済み');
      const configuration = join(stored.path, saved.id, 'runtime.json'); writeFileSync(configuration, JSON.stringify({ mfa_key: 'f'.repeat(64) }));
      await region.getByRole('button', { name: '自動保存の一覧を更新', exact: true }).click(); await expect(target).not.toContainText('一時復元：照合済み');
      await target.getByRole('button', { name: '復元を確認', exact: true }).click(); await expect(region.getByRole('alert')).toContainText('作成時から変わっています'); await expect(target).not.toContainText('一時復元：照合済み');
      const stopped = once(worker, 'exit'); worker.kill('SIGTERM'); await stopped;
      await region.getByRole('button', { name: '自動保存の一覧を更新', exact: true }).click(); await expect(region).toContainText('停止・要確認');
      assert.deepEqual(rows(), before); assert.equal(db.prepare('SELECT amount FROM participant_receipts WHERE participant_id=?').get(person.id).amount, 8800);
      await layout('自動保存要確認'); await screenshot('automatic-backup-attention');
    });
  } finally { if (worker && worker.exitCode === null) { const ended = once(worker, 'exit'); worker.kill('SIGTERM'); await ended; } }
}
for (const [name, viewport] of [['automatic-backup-desktop', { width: 1280, height: 900 }], ['automatic-backup-mobile', { width: 390, height: 844 }], ['automatic-backup-narrow', { width: 320, height: 700 }]]) {
  await test(name + ': automatic snapshots and isolated restore checks', { timeout: 120000 }, () => harness(name, viewport, automaticBackupFlow, true, { SMILE_VERIFICATION_MODE: '1', SMILE_AUTOMATIC_BACKUP: '1', SMILE_VERIFICATION_EPHEMERAL: '0' }, true));
}

async function dropboxBackupFlow({ page, context, db, password, directory, runtimeKey, step, screenshot, layout }) {
  await login(page, password); await expect(page.getByRole('heading', { name: 'イベント一覧', exact: true })).toBeVisible();
  const endpoint = base + '/api/backups/dropbox', headers = { Origin: base }, root = resolve(directory, '../..');
  writeFileSync(join(directory, 'runtime.json'), JSON.stringify({ mfa_key: runtimeKey })); writeFileSync(join(directory, 'verification.json'), JSON.stringify({ kind: 'smile-verification' }));
  const event = await (await page.request.post(base + '/api/seminars', { headers, data: { name: '【架空】Dropbox保存確認', event_type: 'SEMINAR', occurrence_type: 'SINGLE', dates: ['2027-06-01'] } })).json();
  const person = await (await page.request.post(`${base}/api/seminars/${event.id}/participants`, { headers, data: { name: '【架空】Dropbox対象', role: 'dentist', email: 'backup@example.invalid', amount_due: 8000, paid_amount: 8800, payment_status: 'paid', payment_method: 'bank_transfer' } })).json();
  assert.equal((await page.request.post(`${base}/api/seminars/${event.id}/participants/${person.id}/receipt`, { headers })).status(), 200);
  const rows = () => JSON.stringify(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'auth_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({ name }) => [name, db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all()]));
  const before = rows(), section = page.getByRole('region', { name: 'Dropboxへのバックアップ', exact: true });
  await step('未設定ではDropboxへ通信せず、認証・Origin・操作指定を検査して既存のローカル保存を維持', async () => {
    await page.goto(base + '/backups'); await expect(section).toContainText('Dropboxは未設定です'); assert.equal(existsSync(join(root, 'dropbox-calls.txt')), false);
    assert.equal((await page.request.post(endpoint, { headers, data: { action: 'save' } })).status(), 409);
    const guest = await context.browser().newContext(); try { assert.equal((await guest.request.get(endpoint)).status(), 401); assert.equal((await guest.request.post(endpoint, { headers, data: { action: 'save' } })).status(), 401); } finally { await guest.close(); }
    assert.equal((await page.request.post(endpoint, { headers: { Origin: 'https://wrong.example.invalid' }, data: { action: 'save' } })).status(), 403);
    assert.equal((await page.request.post(endpoint, { headers, data: { action: 'save', folder: '/other' } })).status(), 400);
    assert.equal((await page.request.get(endpoint)).headers()['cache-control'], 'no-store'); assert.equal(rows(), before); await layout('Dropbox未設定'); await screenshot('dropbox-not-configured');
  });
  await step('模擬接続で暗号化したコピーを保存・取得・一時復元し、成功記録と件数を表示', async () => {
    const { storeDropboxConnection } = await import('../lib/dropbox-backup.ts'); const { recoveryKey } = await import('../lib/backup-archive.ts');
    const secret = recoveryKey(remember('Synthetic recovery ' + randomBytes(16).toString('hex'))); remember(secret.key);
    storeDropboxConnection(directory, { client_id: 'FAKEAPPKEY123456', refresh_token: remember('SYNTHETIC-REFRESH-TOKEN'), namespace: '123456', folder_id: 'id:fixtureShared', folder: '/歯周基本治療研究会/smileバックアップ', shared_folder_id: '77777', ...secret }, root + '-backups');
    await section.getByRole('button', { name: 'Dropbox保存状況を更新', exact: true }).click(); await expect(section).toContainText('/歯周基本治療研究会/smileバックアップ');
    await section.getByRole('button', { name: 'Dropboxへ今すぐ保存', exact: true }).click(); await expect(section.getByRole('status')).toContainText('取り出したコピーの一時復元と照合が完了');
    await expect(section).toContainText('保存・復元照合の最終成功記録'); await expect(section).toContainText('領収書1件'); await expect(section).toContainText('.smilebackup');
    const local = page.getByRole('region', { name: '自動バックアップと復元確認', exact: true }); await expect(local.getByRole('article')).toHaveCount(1); await expect(local).not.toContainText('まだ保存されていません');
    const result = await (await page.request.get(endpoint)).json(); assert.equal(result.latest.check.paid_total, '8800'); assert.equal(rows(), before); assert.ok(!JSON.stringify(result).includes(secret.key)); assert.ok(!(await page.locator('body').innerText()).includes(runtimeKey)); await layout('Dropbox保存成功'); await screenshot('dropbox-verified');
    await page.reload(); await expect(section).toContainText('保存・復元照合の最終成功記録'); assert.equal(rows(), before);
  });
  await step('Dropbox取得失敗は過去の成功と区別し、再試行で成功してデータ・領収書を維持', async () => {
    writeFileSync(join(root, 'dropbox-fail'), 'synthetic download failure');
    await section.getByRole('button', { name: 'Dropboxへ今すぐ保存', exact: true }).click(); await expect(section.getByRole('alert')).toContainText('完了できませんでした'); await expect(section.getByRole('status')).toHaveCount(0);
    await section.getByRole('button', { name: 'Dropbox保存状況を更新', exact: true }).click(); await expect(section).toContainText('失敗した記録があります'); await expect(section).toContainText('最終成功記録');
    rmSync(join(root, 'dropbox-fail')); await section.getByRole('button', { name: 'Dropboxへ今すぐ保存', exact: true }).click(); await expect(section.getByRole('status')).toContainText('照合が完了'); await expect(section).not.toContainText('失敗した記録があります'); assert.equal(rows(), before);
    assert.equal(db.prepare('SELECT amount FROM participant_receipts WHERE participant_id=?').get(person.id).amount, 8800); await layout('Dropbox再試行'); await screenshot('dropbox-retried');
  });
}
for (const [name, viewport] of [['dropbox-backup-desktop', { width: 1280, height: 900 }], ['dropbox-backup-mobile', { width: 390, height: 844 }], ['dropbox-backup-narrow', { width: 320, height: 700 }]]) {
  await test(name + ': encrypted offsite snapshots with a mock Dropbox service', { timeout: 120000 }, () => harness(name, viewport, dropboxBackupFlow, true, { SMILE_VERIFICATION_MODE: '1', SMILE_AUTOMATIC_BACKUP: '1', SMILE_VERIFICATION_EPHEMERAL: '0' }, true, true));
}
