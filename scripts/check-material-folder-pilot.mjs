import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';

const directory = mkdtempSync(join(tmpdir(), 'smile-materials-browser-'));
const base = 'http://localhost:3310';
const password = randomBytes(24).toString('base64url');
const env = { ...process.env, SMILE_VERIFICATION_DATA_DIR: directory, PORT: '3310', SMILE_VERIFICATION_ORIGIN: base };
let server, browser, logs = '';
try {
  execFileSync(process.execPath, ['scripts/verification.mjs', 'setup', 'material-tester@example.invalid'], { env, input: JSON.stringify({ password }), stdio: 'pipe' });
  server = spawn(process.execPath, ['scripts/verification.mjs', 'start'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-3000); });
  for (let attempt = 0; attempt < 300 && !logs.includes('Ready in'); attempt++) {
    if (server.exitCode !== null) throw new Error('Verification server failed to start');
    await delay(100);
  }
  assert.ok(logs.includes('Ready in'), 'verification server readiness');
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  const page = await context.newPage(); page.setDefaultTimeout(30000);
  await page.goto(base + '/verification');
  await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible();
  assert.equal((await page.request.put(base + '/api/verification/materials/1', {headers:{origin:base},data:{}})).status(), 401);
  await page.getByLabel('メールアドレス').fill('material-tester@example.invalid');
  await page.getByLabel('パスワード').fill(password);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await page.waitForURL(base + '/');
  await page.goto(base + '/verification');
  const sample = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '【検証】セミナー', exact:true }) });
  await sample.getByRole('link', { name: '資料フォルダ連携を試す' }).click();
  await expect(page.getByText('資料フォルダは未登録です。')).toBeVisible();
  const id = page.url().split('/').at(-1), api = base + '/api/verification/materials/' + id;
  const folderId = 'id:example01', folderPath = '/検証用/20270115_サンプル講座';
  assert.equal((await page.request.put(api, {headers:{origin:'https://other.example.invalid'},data:{folderId,folderPath}})).status(),403);
  await page.getByLabel('DropboxフォルダID').fill(folderId);
  await page.getByLabel('Dropboxフォルダパス').fill(folderPath);
  await page.getByRole('button', {name:'結び付けを保存'}).click();
  await expect(page.getByRole('status')).toContainText('保存しました');
  await page.reload();
  const link = page.getByRole('link',{name:'Dropboxで資料フォルダを開く'});
  await expect(link).toBeVisible();
  const url = new URL(await link.getAttribute('href'));
  assert.equal(url.origin,'https://www.dropbox.com');
  assert.equal(decodeURIComponent(url.pathname),'/home'+folderPath);
  assert.equal((await page.request.put(api,{headers:{origin:base},data:{folderId:'id:different02',folderPath}})).status(),409);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.goto(base + '/verification');
  await page.getByRole('article').filter({has:page.getByRole('heading',{name:'【検証】講演会',exact:true})})
    .getByRole('link',{name:'資料フォルダ連携を試す'}).click();
  await expect(page.getByText('資料フォルダは未登録です。')).toBeVisible();
  console.log('PASS: verification route access, same-origin writes, mobile use, persisted event link, separate event and collision rejection');
} catch (error) {
  console.error((error instanceof Error ? error.message : String(error)).replaceAll(password,'[redacted]'));
  process.exitCode=1;
} finally {
  await browser?.close();
  if (server && server.exitCode===null) { const stopped=once(server,'exit'); server.kill('SIGTERM'); await stopped; }
  rmSync(directory, { recursive:true, force:true });
}
