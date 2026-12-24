import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, symlinkSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { createAuthStore } from '../lib/auth.ts';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';
import { recoveryKey, encryptSnapshot, inspectEncryptedSnapshot } from '../lib/backup-archive.ts';
import { createDropboxBackup, connectDropbox, storeDropboxConnection, dropboxConnectionPath } from '../lib/dropbox-backup.ts';
import { persistentReviewSettings, verifyPersistentReviewStore } from '../lib/persistent-review.ts';
import { parseMigrationSource, importDropboxMigration } from '../lib/dropbox-migration.ts';
import { migrationDropboxMock, mockClient, mockFolder } from './helpers/dropbox-migration-mock.mjs';
import { privateTerminal } from './helpers/private-terminal.mjs';

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'smile-dropbox-migration-')), project = join(root, 'mac'), active = join(project, 'data/verification'), mount = join(root, 'disk'), backupRoot = join(root, 'backups');
  mkdirSync(active, { recursive: true, mode: 0o700 }); mkdirSync(mount);
  writeFileSync(join(project, 'review-install.json'), JSON.stringify({ kind: 'smile-review-restart', version: 1 }));
  const key = randomBytes(32).toString('hex'), password = randomBytes(24).toString('base64url');
  writeFileSync(join(active, 'runtime.json'), JSON.stringify({ mfa_key: key }), { mode: 0o600 });
  writeFileSync(join(active, 'verification.json'), JSON.stringify({ kind: 'smile-verification' }), { mode: 0o600 });
  const db = new Database(join(active, 'seminars.db')); db.pragma('journal_mode=WAL');
  await createAuthStore(db, key).createUser('review@example.invalid', password, 'member');
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO seminars VALUES(1,'Synthetic source');
    CREATE TABLE participants(id INTEGER PRIMARY KEY,name TEXT,payment_status TEXT,paid_amount INTEGER); INSERT INTO participants VALUES(1,'Synthetic person','paid',8800);
    CREATE TABLE participant_receipts(id INTEGER PRIMARY KEY,amount INTEGER,pdf BLOB); INSERT INTO participant_receipts VALUES(1,8800,X'25504446');
    CREATE TABLE event_mail_drafts(id INTEGER PRIMARY KEY,body TEXT); INSERT INTO event_mail_drafts VALUES(1,'Keep draft');
    CREATE TABLE archived_tasks(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO archived_tasks VALUES(1,'retired');`);
  const manager = createAutomaticBackup(active, { enabled: true, backupRoot }), saved = await manager.save('manual');
  const archive = join(root, 'source.smilebackup'), secret = recoveryKey(password);
  await manager.withVerifiedSnapshot(saved, async directory => encryptSnapshot(directory, archive, secret));
  const checked = await inspectEncryptedSnapshot(archive, password);
  const source = { kind: 'smile-server-migration-v1', client_id: mockClient, folder: mockFolder,
    file_name: 'smile-' + createHash('sha256').update(active).digest('hex').slice(0, 12) + '-' + saved.id + '.smilebackup', manifest_hash: checked.version };
  const mock = migrationDropboxMock([{ name: source.file_name, bytes: readFileSync(archive) }]);
  const connection = await connectDropbox({ client_id: mockClient, code: 'SYNTHETIC-CODE', verifier: 'SYNTHETIC-VERIFIER', folder: mockFolder }, mock.fetcher);
  storeDropboxConnection(active, { ...connection, ...secret }, backupRoot);
  const settings = persistentReviewSettings({ SMILE_PERSISTENT_MOUNT_PATH: mount, SMILE_PERSISTENT_DATA_DIR: join(mount, 'smile/verification'), RENDER_EXTERNAL_URL: 'https://persistent.example.invalid' });
  const mountInfo = `100 1 8:1 / ${mount} rw - ext4 /dev/fixture rw`;
  return { root, project, active, mount, backupRoot, db, key, password, source, mock, connection, settings, mountInfo,
    close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('Dropbox HTTPS restore matches the exact Mac manifest, preserves login/receipts/drafts and configures independent server backups with the same recovery password', async () => {
  const f = await fixture();
  try {
    const check = await importDropboxMigration(f.settings, f.source, f.connection, f.password, f.mock.fetcher, f.mountInfo);
    assert.equal(check.version, f.source.manifest_hash); assert.equal(check.paid_total, '8800');
    verifyPersistentReviewStore(f.settings, f.mountInfo);
    const db = new Database(join(f.settings.directory, 'seminars.db'));
    try {
      const login = await createAuthStore(db, JSON.parse(readFileSync(join(f.settings.directory, 'runtime.json'))).mfa_key).login('review@example.invalid', f.password);
      assert.equal(login.stage, 'full'); assert.equal(db.prepare('SELECT amount FROM participant_receipts').get().amount, 8800);
      assert.equal(db.prepare('SELECT body FROM event_mail_drafts').get().body, 'Keep draft'); assert.equal(db.prepare('SELECT state FROM archived_tasks').get().state, 'retired');
    } finally { db.close(); }
    const config = dropboxConnectionPath(f.settings.directory, f.settings.backupRoot);
    assert.equal(statSync(config).mode & 0o777, 0o600); assert.ok(!readFileSync(config, 'utf8').includes(f.password));
    const manager = createAutomaticBackup(f.settings.directory, { enabled: true, backupRoot: f.settings.backupRoot, projectRoot: process.cwd() });
    const result = await createDropboxBackup(f.settings.directory, { manager, backupRoot: f.settings.backupRoot, fetcher: f.mock.fetcher }).sync(true);
    assert.equal(result.latest.check.paid_total, '8800'); assert.notEqual(result.latest.file_name, f.source.file_name);
    const uploaded = [...f.mock.files.values()].find(file => file.name === result.latest.file_name), copy = join(f.root, 'server.smilebackup');
    writeFileSync(copy, uploaded.bytes); assert.equal((await inspectEncryptedSnapshot(copy, f.password)).paid_total, '8800');
    assert.equal(f.db.prepare('SELECT paid_amount FROM participants').get().paid_amount, 8800);
  } finally { f.close(); }
});

test('wrong password/manifest, changed bytes/revision/share, oversized metadata and authorization failure never place or seed data', async () => {
  for (const mode of ['password', 'manifest', 'changedBytes', 'changedRevision', 'changedShare', 'readOnly', 'oversized', 'authorization']) {
    const f = await fixture();
    try {
      if (!['password', 'manifest'].includes(mode)) f.mock.failures[mode] = true;
      const source = mode === 'manifest' ? { ...f.source, manifest_hash: '0'.repeat(64) } : f.source;
      let error; try { await importDropboxMigration(f.settings, source, f.connection, mode === 'password' ? 'wrong-password-123456' : f.password, f.mock.fetcher, f.mountInfo); } catch (caught) { error = caught; }
      assert.ok(error, mode); for (const secret of [f.password, f.key, f.connection.refresh_token]) assert.ok(!error.message.includes(secret));
      assert.ok(!existsSync(f.settings.directory), mode); assert.ok(!existsSync(dropboxConnectionPath(f.settings.directory, f.settings.backupRoot)));
      assert.ok(!existsSync(join(f.mount, '.smile-initial-import-lock'))); assert.ok(!readdirSync(f.mount).some(name => name.startsWith('.smile-dropbox-import-')));
    } finally { f.close(); }
  }
});

test('actual Render-Shell CLI consumes the public descriptor and hidden credentials, imports exact data, and verifies its first server backup without echoing secrets', async () => {
  const f = await fixture();
  try {
    const remote = join(f.root, 'shell-fixture'); mkdirSync(remote);
    const sourceArchive = join(f.root, 'source.smilebackup');
    writeFileSync(join(remote, 'migration-seed.json'), JSON.stringify([{ name: f.source.file_name, path: sourceArchive }]));
    const hook = join(f.root, 'mount-hook.mjs');
    writeFileSync(hook, `import fs from 'node:fs';import{syncBuiltinESMExports}from'node:module';const read=fs.readFileSync;fs.readFileSync=(p,...a)=>String(p)==='/proc/self/mountinfo'?${JSON.stringify(f.mountInfo)}:read(p,...a);syncBuiltinESMExports();`);
    const driver = join(f.root, 'terminal-driver.py');
    writeFileSync(driver, String.raw`import os,sys,json,pty,subprocess,select,time
config=json.loads(sys.stdin.read())
master,slave=pty.openpty()
child=subprocess.Popen([config['node'],'scripts/restore-persistent-from-dropbox.mjs'],stdin=slave,stdout=slave,stderr=slave,env=os.environ.copy(),close_fds=True)
os.close(slave)
output=b''
step=0
prompts=['貼り付けてEnter：','認証コード（非表示）：','バックアップ用パスワード（非表示）：']
answers=[json.dumps(config['source'],ensure_ascii=True),config['code'],config['password']]
deadline=time.monotonic()+35
try:
 while time.monotonic()<deadline:
  if select.select([master],[],[],0.1)[0]:
   try: chunk=os.read(master,65536)
   except OSError: break
   if not chunk: break
   output+=chunk
   if len(output)>262144: raise RuntimeError('output too large')
   if step<len(prompts) and prompts[step] in output.decode('utf-8',errors='replace'):
    time.sleep(0.05)
    os.write(master,(answers[step]+chr(10)).encode())
    step+=1
  if child.poll() is not None: break
 else: raise RuntimeError('terminal timeout')
 code=child.wait(timeout=3)
 sys.stdout.buffer.write(output)
 sys.exit(code if step==3 else 12)
except Exception:
 child.kill();child.wait();print('terminal fixture failed',file=sys.stderr);sys.exit(13)
finally: os.close(master)
`);
    const code = randomBytes(18).toString('base64url');
    const result = spawnSync('python3', [driver], { env: { ...process.env,
      SMILE_MIGRATION_FIXTURE_DIR: remote, SMILE_PERSISTENT_MOUNT_PATH: f.mount, SMILE_PERSISTENT_DATA_DIR: f.settings.directory,
      SMILE_PERSISTENT_ORIGIN: f.settings.origin, SMILE_PERSISTENT_MAINTENANCE: '1',
      NODE_OPTIONS: '--import=' + pathToFileURL(hook).href + ' --import=' + pathToFileURL(resolve('tests/helpers/dropbox-migration-mock.mjs')).href },
      input: JSON.stringify({ node: process.execPath, source: f.source, code, password: f.password }), encoding: 'utf8', timeout: 40000 });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes('サーバーからのDropbox保存・取得・一時復元照合も完了'));
    for (const secret of [f.password, f.key, code]) assert.ok(!(result.stdout + result.stderr).includes(secret), 'secret must not be echoed');
    verifyPersistentReviewStore(f.settings, f.mountInfo);
    const db = new Database(join(f.settings.directory, 'seminars.db'), { readonly: true });
    try { assert.equal(db.prepare('SELECT amount FROM participant_receipts').get().amount, 8800); } finally { db.close(); }
  } finally { f.close(); }
});

test('descriptor validation and existing targets/settings/locks reject retries without OAuth/network or secret replacement', async () => {
  const f = await fixture();
  try {
    for (const patch of [{ file_name: '../source.smilebackup' }, { client_id: 'bad' }, { folder: '/a/../b' }, { manifest_hash: 'bad' }, { refresh_token: 'private' }]) assert.throws(() => parseMigrationSource({ ...f.source, ...patch }));
    const before = f.mock.calls.length; mkdirSync(f.settings.directory, { recursive: true }); writeFileSync(join(f.settings.directory, 'keep'), 'keep');
    await assert.rejects(importDropboxMigration(f.settings, f.source, f.connection, f.password, f.mock.fetcher, f.mountInfo));
    assert.equal(readFileSync(join(f.settings.directory, 'keep'), 'utf8'), 'keep'); assert.equal(f.mock.calls.length, before);
  } finally { f.close(); }
});

test('standalone Mac preparation runs the installed backup code and emits only a public source descriptor, never token/key/password values', async () => {
  const f = await fixture();
  try {
    symlinkSync(resolve('lib'), join(f.project, 'lib'), 'dir');
    const tools = join(f.root, 'bin'); mkdirSync(tools); writeFileSync(join(tools, 'lsof'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const remote = join(f.root, 'synthetic-remote'); mkdirSync(remote);
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(resolve('tests/helpers/dropbox-migration-mock.mjs')).href, 'scripts/prepare-server-migration.mjs', f.project],
      { env: { ...process.env, PATH: tools + ':' + process.env.PATH, SMILE_REVIEW_BACKUP_ROOT: f.backupRoot, SMILE_MIGRATION_FIXTURE_DIR: remote }, encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, 0, result.stderr);
    const descriptor = parseMigrationSource(JSON.parse(result.stdout.split('\n').find(line => line.startsWith('SMILE_MIGRATION_INFO=')).slice('SMILE_MIGRATION_INFO='.length)));
    assert.equal(descriptor.client_id, mockClient); assert.equal(descriptor.folder, mockFolder);
    const check = await inspectEncryptedSnapshot(join(remote, descriptor.file_name), f.password); assert.equal(check.version, descriptor.manifest_hash);
    for (const secret of [f.password, f.key, f.connection.refresh_token]) assert.ok(!(result.stdout + result.stderr).includes(secret));
    assert.equal(f.db.prepare('SELECT paid_amount FROM participants').get().paid_amount, 8800);
    writeFileSync(join(tools, 'lsof'), '#!/bin/sh\nexit 0\n');
    const blocked = spawnSync(process.execPath, ['scripts/prepare-server-migration.mjs', f.project], { env: { ...process.env, PATH: tools + ':' + process.env.PATH }, encoding: 'utf8', timeout: 5000 });
    assert.equal(blocked.status, 1); assert.ok(!blocked.stdout.includes('SMILE_MIGRATION_INFO='));
  } finally { f.close(); }
});

function treeBytes(directory, prefix = '') {
  const result = {};
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relative = join(prefix, entry.name), path = join(directory, entry.name);
    if (entry.isDirectory()) Object.assign(result, treeBytes(path, relative));
    else result[relative] = createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  return result;
}

test('new-password Mac helper creates a fresh copy from live source, preserves old archives/settings, and migrates with the new password while keeping original login', async () => {
  const f = await fixture();
  try {
    symlinkSync(resolve('lib'), join(f.project, 'lib'), 'dir');
    const original = createDropboxBackup(f.active, { manager: createAutomaticBackup(f.active, { enabled: true, backupRoot: f.backupRoot }), backupRoot: f.backupRoot, fetcher: f.mock.fetcher });
    const previous = await original.sync(true);
    const before = treeBytes(f.backupRoot), runtime = readFileSync(join(f.active, 'runtime.json'));
    const tools = join(f.root, 'bin'); mkdirSync(tools); writeFileSync(join(tools, 'lsof'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const temporary = join(f.root, 'temporary'); mkdirSync(temporary);
    const remote = join(f.root, 'synthetic-remote'); mkdirSync(remote);
    const seed = [...f.mock.files.values()].map(file => {
      const path = join(remote, file.name); writeFileSync(path, file.bytes, { mode: 0o600 }); return { name: file.name, path };
    });
    writeFileSync(join(remote, 'migration-seed.json'), JSON.stringify(seed));
    const newPassword = randomBytes(24).toString('base64url');
    const result = privateTerminal([process.execPath, 'scripts/prepare-server-migration-new-password.mjs', f.project],
      ['新しい移行用パスワード（非表示）：', '同じ新しいパスワードをもう一度（非表示）：'], [newPassword, newPassword],
      { PATH: tools + ':' + process.env.PATH, TMPDIR: temporary, SMILE_REVIEW_BACKUP_ROOT: f.backupRoot, SMILE_MIGRATION_FIXTURE_DIR: remote,
        NODE_OPTIONS: '--import=' + pathToFileURL(resolve('tests/helpers/dropbox-migration-mock.mjs')).href });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes('新しい移行用コピーの保存・取得・復元照合が完了'));
    const descriptor = parseMigrationSource(JSON.parse(result.stdout.split('\n').find(line => line.startsWith('SMILE_MIGRATION_INFO=')).slice('SMILE_MIGRATION_INFO='.length)));
    assert.notEqual(descriptor.file_name, previous.latest.file_name);
    const archive = join(remote, descriptor.file_name), checked = await inspectEncryptedSnapshot(archive, newPassword);
    assert.equal(checked.version, descriptor.manifest_hash); assert.equal(checked.paid_total, '8800');
    await assert.rejects(inspectEncryptedSnapshot(archive, f.password));
    assert.deepEqual(treeBytes(f.backupRoot), before); assert.deepEqual(readFileSync(join(f.active, 'runtime.json')), runtime);
    for (const file of seed) assert.deepEqual(readFileSync(file.path), [...f.mock.files.values()].find(item => item.name === file.name).bytes);
    assert.deepEqual(readdirSync(temporary), []);
    for (const secret of [f.password, newPassword, f.key, f.connection.refresh_token]) assert.ok(!(result.stdout + result.stderr).includes(secret));
    const server = migrationDropboxMock([{ name: descriptor.file_name, bytes: readFileSync(archive) }]);
    const imported = await importDropboxMigration(f.settings, descriptor, f.connection, newPassword, server.fetcher, f.mountInfo);
    assert.equal(imported.version, descriptor.manifest_hash);
    const db = new Database(join(f.settings.directory, 'seminars.db'));
    try {
      const auth = createAuthStore(db, JSON.parse(readFileSync(join(f.settings.directory, 'runtime.json'))).mfa_key);
      assert.equal((await auth.login('review@example.invalid', f.password)).stage, 'full');
      assert.equal(db.prepare('SELECT amount FROM participant_receipts').get().amount, 8800);
      assert.equal(db.prepare('SELECT body FROM event_mail_drafts').get().body, 'Keep draft');
    } finally { db.close(); }
    const manager = createAutomaticBackup(f.settings.directory, { enabled: true, backupRoot: f.settings.backupRoot, projectRoot: process.cwd() });
    const saved = await createDropboxBackup(f.settings.directory, { manager, backupRoot: f.settings.backupRoot, fetcher: server.fetcher }).sync(true);
    const copy = join(f.root, 'new-server.smilebackup'); writeFileSync(copy, [...server.files.values()].find(item => item.name === saved.latest.file_name).bytes);
    assert.equal((await inspectEncryptedSnapshot(copy, newPassword)).paid_total, '8800');
  } finally { f.close(); }
});

test('new-password Mac helper rejects short/overlong/mismatched input and provider corruption, cleans temporary settings and never modifies existing settings/backups', async () => {
  for (const mode of ['short', 'overlong', 'mismatch', 'corrupt']) {
    const f = await fixture();
    try {
      symlinkSync(resolve('lib'), join(f.project, 'lib'), 'dir');
      const before = treeBytes(f.backupRoot), password = randomBytes(24).toString('base64url');
      const tools = join(f.root, 'bin'); mkdirSync(tools); writeFileSync(join(tools, 'lsof'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
      const temporary = join(f.root, 'temporary'); mkdirSync(temporary);
      const remote = join(f.root, 'synthetic-remote'); mkdirSync(remote);
      const hook = join(f.root, 'broken-provider.mjs');
      writeFileSync(hook, `import{migrationDropboxMock}from ${JSON.stringify(pathToFileURL(resolve('tests/helpers/dropbox-migration-mock.mjs')).href)};const m=migrationDropboxMock([],process.env.SMILE_MIGRATION_FIXTURE_DIR);m.failures.changedBytes=true;globalThis.fetch=m.fetcher;`);
      const prompts = ['新しい移行用パスワード（非表示）：'];
      const answers = [mode === 'short' ? 'short' : mode === 'overlong' ? password.repeat(10) : password];
      if (!['short', 'overlong'].includes(mode)) { prompts.push('同じ新しいパスワードをもう一度（非表示）：'); answers.push(mode === 'mismatch' ? 'different-password-12345' : password); }
      const result = privateTerminal([process.execPath, 'scripts/prepare-server-migration-new-password.mjs', f.project], prompts, answers,
        { PATH: tools + ':' + process.env.PATH, TMPDIR: temporary, SMILE_REVIEW_BACKUP_ROOT: f.backupRoot, SMILE_MIGRATION_FIXTURE_DIR: remote,
          NODE_OPTIONS: '--import=' + pathToFileURL(mode === 'corrupt' ? hook : resolve('tests/helpers/dropbox-migration-mock.mjs')).href });
      assert.equal(result.status, 1, mode + result.stderr); assert.ok(!result.stdout.includes('SMILE_MIGRATION_INFO='));
      assert.deepEqual(treeBytes(f.backupRoot), before); assert.deepEqual(readdirSync(temporary), []);
      for (const secret of [password, f.key, f.connection.refresh_token]) assert.ok(!(result.stdout + result.stderr).includes(secret));
      assert.equal(f.db.prepare('SELECT paid_amount FROM participants').get().paid_amount, 8800);
    } finally { f.close(); }
  }
});
