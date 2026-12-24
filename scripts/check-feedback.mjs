// Isolated HTTP + browser acceptance check. Synthetic data only; no connected services.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { chromium } from 'playwright';

const evidence = resolve(process.env.SMILE_FEEDBACK_EVIDENCE ?? 'test-results/feedback'); mkdirSync(evidence, { recursive: true });
for (const name of ['result.json', 'failure.txt', 'feedback-detail-desktop.png', 'feedback-detail-mobile.png', 'feedback-list-desktop.png', 'feedback-list-mobile.png']) rmSync(join(evidence, name), { force: true });
const root = mkdtempSync(join(evidence, 'fixture-')), directory = join(root, 'data'); mkdirSync(directory);
const base = 'http://127.0.0.1:3307', key = randomBytes(32).toString('hex');
const people = [1, 2, 3].map(i => ({ email: `feedback-check-${i}@example.invalid`, password: randomBytes(24).toString('base64url') }));
const env = { ...process.env, NODE_ENV: 'production', SMILE_DATA_DIR: directory, AUTH_MFA_KEY: key, APP_ORIGIN: base, SMILE_VERIFICATION_MODE: '1', SMILE_AUTOMATIC_BACKUP: '0' };
for (const name of ['SMILE_PERSISTENT_MOUNT_PATH', 'SMILE_PERSISTENT_DATA_DIR', 'SMILE_PERSISTENT_MAINTENANCE', 'SMILE_VERIFICATION_DATA_DIR', 'NODE_OPTIONS']) delete env[name];
const setup = spawnSync(process.execPath, ['--input-type=module', '-e', `import{getDb}from'./lib/db.ts';import{createAuthStore}from'./lib/auth.ts';let input='';for await(const chunk of process.stdin)input+=chunk;const people=JSON.parse(input),db=getDb(),auth=createAuthStore(db,process.env.AUTH_MFA_KEY);for(const person of people)await auth.createUser(person.email,person.password,'member');db.prepare('INSERT INTO seminars(name) VALUES(?)').run('Keep existing event');db.prepare("INSERT INTO participants(seminar_id,name,payment_status,paid_amount) VALUES(1,?,'paid',8800)").run('Keep existing person');db.close();`], { env, input: JSON.stringify(people), encoding: 'utf8' });
assert.equal(setup.status, 0, setup.stderr);
let server, browser, logs = '';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function start() {
  logs = ''; server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3307'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', value => { logs = (logs + value).slice(-10000); }); server.stderr.on('data', value => { logs = (logs + value).slice(-10000); });
  for (let i = 0; i < 250; i++) { if (server.exitCode !== null) throw new Error('Isolated server stopped'); try { if ((await fetch(base + '/login')).status === 200) return; } catch {} await delay(100); }
  throw new Error('Isolated server not ready');
}
async function stop() { if (server?.exitCode === null) { const exit = new Promise(resolve => server.once('exit', resolve)); server.kill('SIGTERM'); await exit; } }
async function login(person) {
  const response = await fetch(base + '/api/auth/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(person) });
  assert.equal(response.status, 200); assert.equal((await response.json()).stage, 'full');
  const cookie = response.headers.getSetCookie().find(value => value.startsWith('smile_session=') && !value.startsWith('smile_session=;'));
  assert.ok(cookie, 'Authenticated session cookie must exist');
  return { Cookie: cookie.split(';')[0], Origin: base, 'Content-Type': 'application/json' };
}
async function call(path, headers, method = 'GET', body) {
  const response = await fetch(base + path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { response, data: await response.json() };
}
async function contextFor(headers, viewport) {
  const context = await browser.newContext({ viewport }); const at = headers.Cookie.indexOf('=');
  await context.addCookies([{ name: headers.Cookie.slice(0, at), value: headers.Cookie.slice(at + 1), url: base, httpOnly: true, secure: false, sameSite: 'Strict' }]); return context;
}
try {
  await start();
  for (const path of ['/api/feedback', '/api/feedback/1']) assert.equal((await fetch(base + path)).status, 401);
  const a = await login(people[0]), b = await login(people[1]), owner = await login(people[2]);
  const denied = await call('/api/feedback', { ...a, Origin: 'https://other.example.invalid' }, 'POST', { title: 'No', body: 'No', kind: 'bug' }); assert.equal(denied.response.status, 403);
  const spoofed = await call('/api/feedback', a, 'POST', { title: 'No', body: 'No', kind: 'bug', author_id: 2 }); assert.equal(spoofed.response.status, 400);
  const oversized = await call('/api/feedback', a, 'POST', { title: 'No', body: 'x'.repeat(20000), kind: 'bug' }); assert.equal(oversized.response.status, 413);
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium', headless: true });
  const pc = await contextFor(a, { width: 1280, height: 900 }), mobile = await contextFor(b, { width: 390, height: 844 });
  const page = await pc.newPage(), phone = await mobile.newPage(), errors = [];
  for (const target of [page, phone]) { target.on('pageerror', error => errors.push(error.message)); target.on('console', message => { if (message.type() === 'error' && !/Failed to load resource:.*409/.test(message.text())) errors.push(message.text()); }); }
  await page.goto(base + '/feedback'); await page.getByRole('heading', { name: '改善リスト', exact: true }).waitFor();
  await page.getByLabel('ひとことで', { exact: true }).fill('検索をもう少し使いやすくしたい');
  await page.getByLabel('気づいたこと', { exact: true }).fill('名前の一部でも検索したいです。\n<script>window.feedbackPwned=true</script>');
  await page.getByLabel('対象の画面（任意）', { exact: true }).fill('参加者一覧');
  await page.getByRole('button', { name: '投稿する', exact: true }).click(); await page.waitForURL(/\/feedback\/\d+$/);
  const id = Number(new URL(page.url()).pathname.split('/').at(-1)); assert.ok(id > 0);
  assert.equal(await page.evaluate(() => window.feedbackPwned), undefined);
  assert.ok(await page.getByText('投稿者：' + people[0].email).count());
  await phone.goto(base + '/feedback'); await phone.getByRole('heading', { name: '改善リスト', exact: true }).waitFor();
  await phone.getByRole('link', { name: '内容・コメントを見る', exact: true }).click(); await phone.waitForURL(base + '/feedback/' + id);
  await phone.getByLabel('コメントを書く', { exact: true }).fill('スマートフォンでも同じ点が気になりました。');
  await phone.getByRole('button', { name: 'コメントを投稿', exact: true }).click(); await phone.getByText('コメントを投稿しました。', { exact: true }).waitFor();
  assert.equal(await phone.getByLabel('コメントを書く', { exact: true }).evaluate(node => node.matches(':user-invalid')), false, 'Successful comment must not leave an empty field styled as an error');
  await phone.getByLabel('対応状況を変更', { exact: true }).selectOption('working'); await phone.getByText('対応状況を保存しました。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '最新を確認', exact: true }).click(); await page.getByText('スマートフォンでも同じ点が気になりました。', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('対応状況を変更').inputValue(), 'working');
  const before = (await call('/api/feedback/' + id, owner)).data;
  const next = await call('/api/feedback/' + id, owner, 'PATCH', { status: 'checking', revision: before.item.revision }); assert.equal(next.response.status, 200);
  await page.getByLabel('対応状況を変更').selectOption('done'); await page.getByRole('alert').filter({ hasText: '別のメンバーが更新しました' }).waitFor();
  await page.getByRole('button', { name: '最新を確認' }).click(); await page.waitForFunction(() => document.querySelector('select')?.value === 'checking');
  await page.screenshot({ path: join(evidence, 'feedback-detail-desktop.png'), fullPage: true });
  await phone.getByRole('button', { name: '最新を確認' }).click(); await phone.waitForFunction(() => document.querySelector('select')?.value === 'checking');
  await phone.screenshot({ path: join(evidence, 'feedback-detail-mobile.png'), fullPage: true });
  for (const target of [page, phone]) assert.ok(await target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'No horizontal overflow');
  await phone.getByRole('link', { name: '← 改善リストへ', exact: true }).click();
  await phone.getByLabel('種類で絞り込み').selectOption('bug'); await phone.getByText('この条件の投稿はありません。', { exact: true }).waitFor();
  await phone.getByLabel('種類で絞り込み').selectOption('improvement'); await phone.getByRole('link', { name: '検索をもう少し使いやすくしたい', exact: true }).waitFor();
  await phone.screenshot({ path: join(evidence, 'feedback-list-mobile.png'), fullPage: true });
  await page.goto(base + '/feedback'); await page.screenshot({ path: join(evidence, 'feedback-list-desktop.png'), fullPage: true });
  const publicPage = await browser.newContext(); const anonymous = await publicPage.newPage(); await anonymous.goto(base + '/feedback'); assert.equal(new URL(anonymous.url()).pathname, '/login'); await publicPage.close();
  assert.equal(errors.length, 0, errors.join('\n'));
  await pc.close(); await mobile.close(); await browser.close(); browser = undefined;
  await stop(); await start();
  const after = await call('/api/feedback/' + id, await login(people[0])); assert.equal(after.data.item.status, 'checking');
  assert.equal(after.data.activity.filter(entry => entry.kind === 'comment').length, 1);
  const db = new Database(join(directory, 'seminars.db'), { readonly: true });
  try { assert.equal(db.prepare('SELECT name,paid_amount FROM participants').get().paid_amount, 8800); assert.equal(db.prepare('SELECT count(*) n FROM auth_users').get().n, 3); }
  finally { db.close(); }
  writeFileSync(join(evidence, 'result.json'), JSON.stringify({ passed: true, authentication: true, csrf: true, impersonation_rejected: true, body_limit: true, two_member_post_comment: true, shared_status: true, conflict: true, xss_escaped: true, mobile_and_pc: true, restarted_with_data: true, no_browser_errors: true }, null, 2));
  console.log('PASS: authenticated feedback, shared posts/comments/status, conflict, no XSS, mobile/desktop, existing8800 and accounts preserved across restart.');
} catch (error) {
  writeFileSync(join(evidence, 'failure.txt'), String(error) + '\n' + logs);
  console.error('Feedback acceptance check failed. See private evidence directory.'); process.exitCode = 1;
} finally { await browser?.close(); await stop(); rmSync(root, { recursive: true, force: true }); }
