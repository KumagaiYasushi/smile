import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { createAuthStore, hashPassword, totpCode } from '../lib/auth.ts';
import { recoveryKey, inspectEncryptedSnapshot } from '../lib/backup-archive.ts';
import { connectDropbox, storeDropboxConnection, dropboxConnectionPath } from '../lib/dropbox-backup.ts';
import { persistentReviewSettings } from '../lib/persistent-review.ts';
import { migrationDropboxMock, mockClient, mockFolder } from './helpers/dropbox-migration-mock.mjs';
import { provisionTrialPair, TrialProvisionError } from '../scripts/provision-trial-pair.mjs';
import { prepareTrialPair } from '../scripts/prepare-trial-pair.mjs';

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'smile-trial-users-')), mount = join(root, 'disk'), active = join(mount, 'smile/verification');
  mkdirSync(active, { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString('hex'), ownerPassword = randomBytes(24).toString('base64url'), backupPassword = randomBytes(24).toString('base64url');
  writeFileSync(join(active, 'runtime.json'), JSON.stringify({ mfa_key: key }), { mode: 0o600 });
  writeFileSync(join(active, 'verification.json'), JSON.stringify({ kind: 'smile-verification' }), { mode: 0o600 });
  const db = new Database(join(active, 'seminars.db')); db.pragma('journal_mode=WAL');
  const auth = createAuthStore(db, key), owner = await auth.createUser('owner@example.invalid', ownerPassword, 'admin');
  const challenge = await auth.login(owner.email, ownerPassword), token = auth.verifyMfa(challenge.token, totpCode(challenge.secret));
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO seminars VALUES(1,'Synthetic');
    CREATE TABLE participants(id INTEGER PRIMARY KEY,name TEXT,payment_status TEXT,paid_amount INTEGER); INSERT INTO participants VALUES(1,'Synthetic','paid',8800);
    CREATE TABLE participant_receipts(id INTEGER PRIMARY KEY,amount INTEGER,pdf BLOB); INSERT INTO participant_receipts VALUES(1,8800,X'25504446');
    CREATE TABLE event_mail_drafts(id INTEGER PRIMARY KEY,body TEXT); INSERT INTO event_mail_drafts VALUES(1,'Keep draft');`);
  const env = { SMILE_PERSISTENT_MOUNT_PATH: mount, SMILE_PERSISTENT_DATA_DIR: active, RENDER_EXTERNAL_URL: 'https://trial.example.invalid' };
  const settings = persistentReviewSettings(env), mountInfo = `100 1 8:1 / ${mount} rw - ext4 /dev/fixture rw`;
  const mock = migrationDropboxMock(), connection = await connectDropbox({ client_id: mockClient, code: 'SYNTHETIC-CODE', verifier: 'SYNTHETIC-VERIFIER', folder: mockFolder }, mock.fetcher);
  storeDropboxConnection(active, { ...connection, ...recoveryKey(backupPassword) }, settings.backupRoot);
  const passwords = [randomBytes(24).toString('base64url'), randomBytes(24).toString('base64url')];
  const issued = { kind: 'smile-trial-pair-v1', users: await Promise.all(passwords.map(async (password, i) => ({ email: `trial0${i + 1}@example.invalid`, password_hash: await hashPassword(password) }))) };
  return { root, mount, active, db, auth, owner, token, key, backupPassword, env, settings, mountInfo, mock, connection, passwords, issued,
    options: { env, mountInfo, fetcher: mock.fetcher }, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}
const count = db => db.prepare('SELECT count(*) n FROM auth_users').get().n;

test('issued pair registers only two members, keeps owner MFA/session and business data, verifies backup, and retries without password changes', async () => {
  const f = await fixture();
  try {
    const owner = f.db.prepare('SELECT * FROM auth_users WHERE id=?').get(f.owner.id), key = readFileSync(join(f.active, 'runtime.json'));
    const config = dropboxConnectionPath(f.active, f.settings.backupRoot), connection = readFileSync(config);
    const result = await provisionTrialPair(f.issued, f.options);
    assert.equal(result.created, true); assert.equal(result.backup_verified, true); assert.equal(result.check.counts.accounts, 3); assert.equal(count(f.db), 3);
    const sessions = [];
    for (let i = 0; i < 2; i++) {
      const login = await f.auth.login(f.issued.users[i].email, f.passwords[i]); sessions.push(login.token);
      assert.equal(login.stage, 'full'); assert.equal(f.auth.getUser(login.token).role, 'member');
      await assert.rejects(f.auth.login(f.issued.users[i].email, f.passwords[1 - i]));
    }
    assert.deepEqual(f.db.prepare('SELECT * FROM auth_users WHERE id=?').get(f.owner.id), owner);
    assert.equal(f.auth.getUser(f.token).role, 'admin'); assert.deepEqual(readFileSync(join(f.active, 'runtime.json')), key); assert.deepEqual(readFileSync(config), connection);
    assert.equal(f.db.prepare('SELECT paid_amount FROM participants').get().paid_amount, 8800);
    assert.equal(f.db.prepare('SELECT hex(pdf) pdf FROM participant_receipts').get().pdf, '25504446');
    assert.equal(f.db.prepare('SELECT body FROM event_mail_drafts').get().body, 'Keep draft');
    const again = await provisionTrialPair(f.issued, f.options); assert.equal(again.created, false); assert.deepEqual(again.ids, result.ids); assert.equal(count(f.db), 3);
    for (const session of sessions) assert.equal(f.auth.getUser(session).role, 'member');
    assert.equal(f.db.prepare("SELECT count(*) n FROM auth_audit WHERE action='trial_user_created'").get().n, 2);
    const copy = join(f.root, 'verified.smilebackup'); writeFileSync(copy, [...f.mock.files.values()].find(file => file.name === again.backup_file).bytes);
    assert.equal((await inspectEncryptedSnapshot(copy, f.backupPassword)).counts.accounts, 3);
    const audit = JSON.stringify(f.db.prepare('SELECT * FROM auth_audit').all());
    for (const password of f.passwords) assert.ok(!audit.includes(password));
    f.db.prepare('UPDATE auth_users SET active=0 WHERE id=?').run(result.ids[0]);
    await assert.rejects(provisionTrialPair(f.issued, f.options), TrialProvisionError);
    assert.equal(f.db.prepare('SELECT active FROM auth_users WHERE id=?').get(result.ids[0]).active, 0);
  } finally { f.close(); }
});

test('conflicts, invalid privilege payloads and failed auditing do not overwrite or partly create trial accounts', async () => {
  const f = await fixture();
  try {
    const calls = f.mock.calls.length;
    await assert.rejects(provisionTrialPair({ ...f.issued, users: [{ ...f.issued.users[0], role: 'admin' }, f.issued.users[1]] }, f.options));
    assert.equal(f.mock.calls.length, calls); assert.equal(count(f.db), 1);
    f.db.exec("CREATE TRIGGER fail_second_trial BEFORE INSERT ON auth_audit WHEN NEW.action='trial_user_created' AND NEW.target_user_id>=3 BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
    await assert.rejects(provisionTrialPair(f.issued, f.options));
    assert.equal(count(f.db), 1); assert.equal(f.db.prepare("SELECT count(*) n FROM auth_audit WHERE action='trial_user_created'").get().n, 0);
    assert.equal(f.auth.getUser(f.token).role, 'admin');
    f.db.exec('DROP TRIGGER fail_second_trial');
    await f.auth.createUser(f.issued.users[0].email, randomBytes(24).toString('base64url'), 'member');
    const old = f.db.prepare('SELECT * FROM auth_users ORDER BY id').all(), before = f.mock.calls.length;
    await assert.rejects(provisionTrialPair(f.issued, f.options), TrialProvisionError);
    assert.deepEqual(f.db.prepare('SELECT * FROM auth_users ORDER BY id').all(), old); assert.equal(f.mock.calls.length, before);
  } finally { f.close(); }
});

test('backup failure before registration prevents changes; failure after registration is explicitly recoverable without reissuing passwords', async () => {
  for (const phase of ['before', 'after']) {
    const f = await fixture();
    try {
      let refreshes = 0;
      const fetcher = (url, options) => {
        if (String(url).endsWith('/oauth2/token') && ++refreshes === (phase === 'before' ? 1 : 2)) return Promise.resolve(new Response('{}', { status: 401 }));
        return f.mock.fetcher(url, options);
      };
      if (phase === 'before') { await assert.rejects(provisionTrialPair(f.issued, { ...f.options, fetcher }), /登録前/); assert.equal(count(f.db), 1); }
      else {
        const result = await provisionTrialPair(f.issued, { ...f.options, fetcher });
        assert.equal(result.created, true); assert.equal(result.backup_verified, false); assert.equal(count(f.db), 3);
        assert.equal((await f.auth.login(f.issued.users[0].email, f.passwords[0])).stage, 'full');
        const retry = await provisionTrialPair(f.issued, f.options); assert.equal(retry.created, false); assert.equal(retry.backup_verified, true);
      }
      assert.equal(f.auth.getUser(f.token).role, 'admin'); assert.equal(f.db.prepare('SELECT paid_amount FROM participants').get().paid_amount, 8800);
    } finally { f.close(); }
  }
});

test('private issuance files contain separate credentials and exact existing-server installer works without plaintext passwords or a deploy', async () => {
  const f = await fixture();
  try {
    const output = join(f.root, 'issued'), result = await prepareTrialPair(output);
    const command = readFileSync(join(output, 'server-registration.txt'), 'utf8');
    const passwords = [1, 2].map(i => readFileSync(join(output, `trial0${i}-login.txt`), 'utf8').match(/^パスワード：(.*)$/m)[1]);
    assert.notEqual(passwords[0], passwords[1]); assert.equal(statSync(output).mode & 0o777, 0o700);
    for (const file of [...result.files, 'issued-verifiers.json']) assert.equal(statSync(join(output, file)).mode & 0o777, 0o600);
    for (const password of passwords) { assert.ok(password.length >= 24); assert.ok(!command.includes(password)); assert.ok(!readFileSync(join(output, 'issued-verifiers.json'), 'utf8').includes(password)); }
    assert.ok(!readFileSync(join(output, 'trial01-login.txt'), 'utf8').includes(passwords[1]));
    const before = readFileSync(join(output, 'trial01-login.txt')); await assert.rejects(prepareTrialPair(output)); assert.deepEqual(readFileSync(join(output, 'trial01-login.txt')), before);
    const forbidden = resolve('..trial-password-output-' + randomBytes(6).toString('hex'));
    await assert.rejects(prepareTrialPair(forbidden)); assert.equal(existsSync(forbidden), false);
    const remote = join(f.root, 'remote'); mkdirSync(remote);
    const hook = join(f.root, 'mount-hook.mjs');
    writeFileSync(hook, `import fs from'node:fs';import{syncBuiltinESMExports}from'node:module';const read=fs.readFileSync;fs.readFileSync=(p,...a)=>String(p)==='/proc/self/mountinfo'?${JSON.stringify(f.mountInfo)}:read(p,...a);syncBuiltinESMExports();`);
    const installed = spawnSync('bash', [], { input: command, env: { ...process.env, ...f.env, SMILE_MIGRATION_FIXTURE_DIR: remote,
      NODE_OPTIONS: '--import=' + pathToFileURL(hook).href + ' --import=' + pathToFileURL(resolve('tests/helpers/dropbox-migration-mock.mjs')).href }, encoding: 'utf8', timeout: 40000 });
    assert.equal(installed.status, 0, installed.stderr); assert.ok(installed.stdout.includes('2名の試用アカウントを一般メンバーとして登録しました'));
    assert.ok(installed.stdout.includes('登録後のDropbox保存・取得・一時復元照合も完了'));
    for (const secret of [...passwords, f.key, f.connection.refresh_token]) assert.ok(!(installed.stdout + installed.stderr).includes(secret));
    for (let i = 0; i < 2; i++) { const login = await f.auth.login(result.ids[i], passwords[i]); assert.equal(f.auth.getUser(login.token).role, 'member'); }
    assert.equal(f.auth.getUser(f.token).role, 'admin');
  } finally { f.close(); }
});
