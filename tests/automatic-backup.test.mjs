import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync, statSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import Database from 'better-sqlite3';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';
import { createAuthStore, totpCode } from '../lib/auth.ts';

async function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'smile-auto-test-')), active = join(root, 'app/data/verification'), backupRoot = join(root, 'SmileBackups');
  mkdirSync(active, { recursive: true });
  const key = randomBytes(32).toString('hex'), password = randomBytes(24).toString('hex');
  writeFileSync(join(active, 'runtime.json'), JSON.stringify({ mfa_key: key }));
  writeFileSync(join(active, 'verification.json'), JSON.stringify({ kind: 'smile-verification' }));
  writeFileSync(join(active, 'review-restart.json'), JSON.stringify({ kind: 'smile-review-restart', version: 1 }));
  const db = new Database(join(active, 'seminars.db')); db.pragma('journal_mode=WAL'); db.pragma('foreign_keys=ON');
  const auth = createAuthStore(db, key); await auth.createUser('private@example.invalid', password, 'admin');
  const challenge = await auth.login('private@example.invalid', password); auth.verifyMfa(challenge.token, totpCode(challenge.secret));
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT); INSERT INTO seminars VALUES(1,'Private event');
    CREATE TABLE participants(id INTEGER PRIMARY KEY,seminar_id INTEGER REFERENCES seminars(id),name TEXT,amount_due INTEGER,paid_amount INTEGER,payment_status TEXT,reception_status TEXT);
    INSERT INTO participants VALUES(1,1,'Private participant',8000,8800,'paid','pending');
    CREATE TABLE participant_receipts(id INTEGER PRIMARY KEY,participant_id INTEGER REFERENCES participants(id),amount INTEGER,pdf BLOB);
    INSERT INTO participant_receipts VALUES(1,1,8800,X'255044462D7061727469636970616E74');
    CREATE TABLE event_mail_drafts(id INTEGER PRIMARY KEY,fields_json TEXT,version TEXT); INSERT INTO event_mail_drafts VALUES(1,'{"subject":"Private draft"}','saved-version');
    CREATE TABLE participant_receipt_name_revisions(receipt_id INTEGER,before_name TEXT,after_name TEXT,PRIMARY KEY(receipt_id)) WITHOUT ROWID;
    INSERT INTO participant_receipt_name_revisions VALUES(1,'Private original','Private correction');
    CREATE TABLE archived_tasks(id INTEGER,status TEXT); INSERT INTO archived_tasks VALUES(1,'retired');
    CREATE VIEW receipts_view AS SELECT * FROM participant_receipts;
    CREATE TRIGGER keep_issued BEFORE UPDATE ON participant_receipts BEGIN SELECT RAISE(ABORT,'keep receipt'); END;`);
  let now = new Date('2026-12-01T14:59:00.000Z');
  const manager = createAutomaticBackup(active, { enabled: true, backupRoot, now: () => now });
  const rows = () => JSON.stringify(db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY name").all()) + JSON.stringify(['seminars', 'participants', 'participant_receipts', 'event_mail_drafts', 'auth_users', 'auth_sessions', 'archived_tasks'].map(name => db.prepare(`SELECT * FROM ${name}`).all()));
  const files = path => Object.fromEntries(readdirSync(path).sort().filter(name => statSync(join(path, name)).isFile()).map(name => [name, createHash('sha256').update(readFileSync(join(path, name))).digest('hex')]));
  return { root, active, backupRoot, key, password, secret: challenge.secret, db, manager, rows, files, now: value => { now = new Date(value); }, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}
test('online backup includes committed WAL, receipts/BLOBs/drafts/all tables/schema/MFA and can actually log in after isolated restoration', async () => {
  const f = await fixture();
  try {
    assert.ok(statSync(join(f.active, 'seminars.db-wal')).size > 0);
    const original = f.rows(), keys = readFileSync(join(f.active, 'runtime.json'));
    assert.equal(f.manager.status().items.length, 0); assert.equal(existsSync(f.backupRoot), false);
    const saved = await f.manager.save('daily'), status = f.manager.status();
    assert.equal(saved.check.records_match, true); assert.equal(saved.check.settings_match, true);
    assert.deepEqual(saved.check.counts, { events: 1, participants: 1, receipts: 1, drafts: 1, accounts: 1 });
    assert.equal(saved.check.paid_total, '8800'); assert.ok(saved.check.tables >= 10);
    assert.equal(f.rows(), original); assert.deepEqual(readFileSync(join(f.active, 'runtime.json')), keys);
    const path = join(status.path, saved.id), before = f.files(path), sourceBefore = f.files(f.active);
    assert.equal(statSync(path).mode & 0o777, 0o700);
    for (const name of readdirSync(path)) assert.equal(statSync(join(path, name)).mode & 0o777, 0o600);
    const report = await f.manager.verify({ id: saved.id, version: saved.version }); assert.equal(report.paid_total, '8800');
    assert.deepEqual(f.files(path), before); assert.deepEqual(f.files(f.active), sourceBefore);
    assert.equal(readdirSync(tmpdir()).filter(name => /^smile-restore-check-[A-Za-z0-9]{6}$/.test(name)).length, 0);
    const text = JSON.stringify([saved, status, report]);
    for (const secret of [f.key, f.password, 'Private participant', 'Private draft', 'Private correction']) assert.ok(!text.includes(secret));
    // An independent recovery copy exercises real password authentication/MFA and stored business values.
    const restored = join(f.root, 'restored'); mkdirSync(restored);
    for (const name of ['seminars.db', 'runtime.json', 'verification.json']) (await import('node:fs')).copyFileSync(join(path, name), join(restored, name));
    const db = new Database(join(restored, 'seminars.db'));
    try {
      const auth = createAuthStore(db, JSON.parse(readFileSync(join(restored, 'runtime.json'))).mfa_key);
      const login = await auth.login('private@example.invalid', f.password); assert.equal(login.stage, 'mfa');
      const step = db.prepare('SELECT last_totp_step FROM auth_users').get().last_totp_step;
      const token = auth.verifyMfa(login.token, totpCode(f.secret, (step + 1) * 30)); assert.equal(auth.getUser(token).email, 'private@example.invalid');
      assert.equal(db.prepare('SELECT amount FROM participant_receipts').get().amount, 8800);
      assert.equal(db.prepare('SELECT fields_json FROM event_mail_drafts').get().fields_json, '{"subject":"Private draft"}');
    } finally { db.close(); }
  } finally { f.close(); }
});
test('Mac-style linked OS temporary paths allow save and isolated restore, while links in selected data and backup paths remain rejected', async () => {
  const f = await fixture();
  try {
    const systemRoot = join(f.root, 'private-var'), osAlias = join(f.root, 'var');
    mkdirSync(systemRoot); symlinkSync(systemRoot, osAlias);
    const sourceRows = f.rows(), sourceFiles = f.files(f.active);
    const program = `
      import assert from 'node:assert/strict';
      import { createAutomaticBackup } from ${JSON.stringify(new URL('../lib/automatic-backup.ts', import.meta.url).href)};
      const manager = createAutomaticBackup(${JSON.stringify(f.active)}, { enabled: true, backupRoot: ${JSON.stringify(f.backupRoot)} });
      const saved = await manager.save('daily');
      assert.equal(saved.check.paid_total, '8800');
      const checked = await manager.verify({id:saved.id,version:saved.version});
      assert.equal(checked.records_match,true); assert.equal(checked.settings_match,true);
      console.log(JSON.stringify(checked.counts));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { env: { ...process.env, TMPDIR: osAlias }, encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, 0, result.stderr); assert.deepEqual(JSON.parse(result.stdout), { events: 1, participants: 1, receipts: 1, drafts: 1, accounts: 1 });
    assert.deepEqual(readdirSync(systemRoot), []); assert.equal(f.rows(), sourceRows);
    // A second SQLite process may update reader coordination in the SHM cache.
    // The database, committed WAL and every settings file must remain identical.
    const durable = values => Object.fromEntries(Object.entries(values).filter(([name]) => name !== 'seminars.db-shm'));
    assert.deepEqual(durable(f.files(f.active)), durable(sourceFiles));
    assert.equal(realpathSync(osAlias), systemRoot);
    const chosenAlias = join(f.root, 'backup-alias'); symlinkSync(f.backupRoot, chosenAlias);
    await assert.rejects(createAutomaticBackup(f.active, { enabled: true, backupRoot: chosenAlias }).save('manual'), /リンク/);
    const sourceAlias = join(f.root, 'app/data/verification-alias'); symlinkSync(f.active, sourceAlias);
    await assert.rejects(createAutomaticBackup(sourceAlias, { enabled: true, backupRoot: f.backupRoot }).save('manual'), /リンク/);
  } finally { f.close(); }
});
test('daily scheduling uses Japan dates, catches up on resume, permits manual saves and isolates instances', async () => {
  const f = await fixture(); try {
    const first = await f.manager.save('daily'); assert.equal((await f.manager.save('daily')).id, first.id);
    f.now('2026-12-01T15:01:00.000Z'); const second = await f.manager.save('daily'); assert.notEqual(second.id, first.id);
    const manual = await f.manager.save('manual'); assert.equal(manual.reason, 'manual'); assert.equal(f.manager.status().items.length, 3);
    f.now('2026-12-08T15:01:00.000Z'); await f.manager.save('daily'); assert.equal(f.manager.status().items.length, 4);
    f.manager.heartbeat(); assert.equal(f.manager.status().worker, 'running'); f.now('2026-12-08T15:05:00.000Z'); assert.equal(f.manager.status().worker, 'stopped');
    f.manager.heartbeat(); f.manager.stop(); assert.equal(f.manager.status().worker, 'stopped');
    const other = createAutomaticBackup(join(f.root, 'other/data/verification'), { enabled: true, backupRoot: f.backupRoot });
    assert.throws(() => other.status()); assert.equal(f.manager.status().items.length, 4);
  } finally { f.close(); }
});
test('30-day retention deletes only owned verified old copies, and failed creation never prunes the last good backup', async () => {
  const f = await fixture(); try {
    const first = await f.manager.save('daily'), root = f.manager.status().path;
    const manualArchive = join(f.backupRoot, 'source-and-data.tar.gz'); writeFileSync(manualArchive, 'keep manual archive');
    const unknown = join(root, 'daily-20261001-1111111111111111'); mkdirSync(unknown); writeFileSync(join(unknown, 'private.txt'), 'keep unknown data');
    f.now('2026-12-31T14:59:00.000Z'); await f.manager.save('daily'); assert.equal(existsSync(join(root, first.id)), true);
    f.now('2027-01-01T14:59:00.000Z');
    const runtime = readFileSync(join(f.active, 'runtime.json')); writeFileSync(join(f.active, 'runtime.json'), '{}');
    await assert.rejects(f.manager.save('daily')); assert.equal(existsSync(join(root, first.id)), true);
    writeFileSync(join(f.active, 'runtime.json'), runtime); await f.manager.save('daily');
    assert.equal(existsSync(join(root, first.id)), false); assert.equal(readFileSync(manualArchive, 'utf8'), 'keep manual archive');
    assert.equal(readFileSync(join(unknown, 'private.txt'), 'utf8'), 'keep unknown data'); assert.equal(f.manager.status().attention, true);
    assert.equal(f.manager.status().items.length, 2);
  } finally { f.close(); }
});
test('live writers and overlapping save/restore operations keep one consistent committed snapshot and reject conflicts', async () => {
  const f = await fixture(), original = Database.prototype.backup;
  try {
    let unblock, copied; const gate = new Promise(resolve => { unblock = resolve; }), finished = new Promise(resolve => { copied = resolve; });
    Database.prototype.backup = async function (...args) { const result = await original.apply(this, args); copied(); await gate; return result; };
    const saving = f.manager.save('daily');
    await assert.rejects(f.manager.save('manual'), /実行中/);
    await finished;
    f.db.prepare('UPDATE participants SET paid_amount=9900').run(); unblock(); const saved = await saving;
    assert.equal(saved.check.paid_total, '8800'); assert.equal(f.db.prepare('SELECT paid_amount FROM participants').get().paid_amount, 9900);
    assert.equal((await f.manager.verify({ id: saved.id, version: saved.version })).paid_total, '8800');
  } finally { Database.prototype.backup = original; f.close(); }
});
test('changed settings, snapshot tampering, unsafe paths, unmarked/disabled sources and invalid requests cannot claim successful recovery', async () => {
  const f = await fixture(); try {
    const saved = await f.manager.save('daily'), root = f.manager.status().path;
    for (const body of [null, {}, { id: '../verification', version: saved.version }, { id: saved.id, version: saved.version, path: '/etc/passwd' }]) await assert.rejects(f.manager.verify(body), { status: 400 });
    const file = join(root, saved.id, 'runtime.json'); writeFileSync(file, JSON.stringify({ mfa_key: 'd'.repeat(64) }));
    await assert.rejects(f.manager.verify({ id: saved.id, version: saved.version }), /変わっています/);
    const changed = f.manager.status().items[0]; assert.equal(changed.check, null);
    await assert.rejects(f.manager.verify({ id: changed.id, version: changed.version }), /作成時から変わっています/);
    assert.equal(f.manager.status().items[0].check, null); assert.ok(f.manager.status().last_failure);
    rmSync(file); symlinkSync(join(f.active, 'runtime.json'), file); assert.equal(f.manager.status().items.length, 0);
    const invalid = createAutomaticBackup(f.active, { enabled: true, backupRoot: join(f.active, 'copies') }); await assert.rejects(invalid.save('daily'));
    const disabled = createAutomaticBackup(f.active, { enabled: false, backupRoot: f.backupRoot }); assert.equal(disabled.status().supported, false); await assert.rejects(disabled.save('daily'));
    rmSync(join(f.active, 'verification.json')); await assert.rejects(f.manager.save('daily'));
  } finally { f.close(); }
});
test('backup or MFA failure is atomic and cannot publish an incomplete copy or modify source records', async () => {
  const f = await fixture(), original = Database.prototype.backup;
  try {
    const rows = f.rows(); Database.prototype.backup = async () => { throw new Error('PRIVATE INTERNAL ERROR'); };
    await assert.rejects(f.manager.save('manual'), error => !error.message.includes('PRIVATE')); assert.equal(f.manager.status().items.length, 0);
    assert.ok(!readdirSync(f.manager.status().path).some(name => name.startsWith('.pending-') || name === '.operation-lock'));
    assert.equal(f.rows(), rows); Database.prototype.backup = original;
    const runtime = readFileSync(join(f.active, 'runtime.json')); writeFileSync(join(f.active, 'runtime.json'), JSON.stringify({ mfa_key: 'e'.repeat(64) }));
    await assert.rejects(f.manager.save('manual')); assert.equal(f.manager.status().items.length, 0);
    writeFileSync(join(f.active, 'runtime.json'), runtime); assert.equal((await f.manager.save('manual')).check.records_match, true);
  } finally { Database.prototype.backup = original; f.close(); }
});
test('background worker creates a snapshot automatically and stops without leaving a running heartbeat', async () => {
  const f = await fixture(); let child;
  try {
    const denied = spawnSync(process.execPath, ['scripts/automatic-backup.mjs'], { env: { ...process.env, SMILE_AUTOMATIC_BACKUP: '0' }, encoding: 'utf8' }); assert.equal(denied.status, 1);
    child = spawn(process.execPath, ['scripts/automatic-backup.mjs'], { env: { ...process.env, SMILE_AUTOMATIC_BACKUP: '1', SMILE_DATA_DIR: f.active, SMILE_REVIEW_BACKUP_ROOT: f.backupRoot, SMILE_VERIFICATION_MODE: '1', SMILE_VERIFICATION_EPHEMERAL: '0' }, stdio: 'ignore' });
    for (let i = 0; i < 100 && !f.manager.status().items.length; i++) await new Promise(resolve => setTimeout(resolve, 30));
    const real = createAutomaticBackup(f.active, { enabled: true, backupRoot: f.backupRoot }); assert.equal(real.status().items.length, 1); assert.equal(real.status().worker, 'running');
    const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; assert.equal(real.status().worker, 'stopped');
    assert.equal(f.db.prepare('SELECT paid_amount FROM participants').get().paid_amount, 8800);
  } finally { if (child && child.exitCode === null) child.kill('SIGKILL'); f.close(); }
});
test('known dead-process locks recover, unknown lock files stay untouched, and altered old copies are not pruned', async () => {
  const f = await fixture(); try {
    const saved = await f.manager.save('daily'), root = f.manager.status().path;
    const lock = join(root, '.operation-lock'); mkdirSync(lock); writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: 2147483647, token: 'dead-test-process' }));
    await f.manager.save('manual'); assert.equal(existsSync(lock), false);
    mkdirSync(lock); writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: 2147483647 })); writeFileSync(join(lock, 'unknown.txt'), 'leave this file');
    await assert.rejects(f.manager.save('manual'), /実行中/); assert.equal(readFileSync(join(lock, 'unknown.txt'), 'utf8'), 'leave this file'); rmSync(lock, { recursive: true });
    writeFileSync(join(root, saved.id, 'runtime.json'), JSON.stringify({ mfa_key: 'e'.repeat(64) })); f.now('2027-02-01T10:00:00.000Z');
    await f.manager.save('daily'); assert.equal(existsSync(join(root, saved.id)), true); assert.equal(f.manager.status().items.find(row => row.id === saved.id).check, null);
    const pending = join(root, '.pending-foreign'); mkdirSync(pending); writeFileSync(join(pending, 'keep'), 'interrupted copy'); await f.manager.save('manual'); assert.equal(readFileSync(join(pending, 'keep'), 'utf8'), 'interrupted copy');
    const alias = join(f.root, 'linked-backups'); symlinkSync(f.backupRoot, alias); await assert.rejects(createAutomaticBackup(f.active, { enabled: true, backupRoot: alias }).save('manual'), /リンク/);
  } finally { f.close(); }
});
test('normal verification start launches the backup worker and stopping the app also stops automatic saving', { skip: existsSync(join(process.cwd(), '.next/BUILD_ID')) ? false : 'Run npm run build for this process integration check' }, async () => {
  const f = await fixture(); let child;
  try {
    let logs = '';
    child = spawn(process.execPath, ['scripts/verification.mjs', 'start', '--production'], { env: { ...process.env, SMILE_VERIFICATION_DATA_DIR: f.active, SMILE_AUTOMATIC_BACKUP: '1', SMILE_REVIEW_BACKUP_ROOT: f.backupRoot, SMILE_VERIFICATION_MODE: '1', SMILE_VERIFICATION_EPHEMERAL: '0', PORT: '3217', SMILE_VERIFICATION_HOST: '127.0.0.1', SMILE_VERIFICATION_ORIGIN: 'https://example.invalid' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => { logs = (logs + chunk).slice(-5000); }); child.stderr.on('data', chunk => { logs = (logs + chunk).slice(-5000); });
    const real = createAutomaticBackup(f.active, { enabled: true, backupRoot: f.backupRoot });
    for (let i = 0; i < 150 && (!logs.includes('Ready in') || !real.status().items.length); i++) { assert.equal(child.exitCode, null, 'verification process exited before readiness'); await new Promise(resolve => setTimeout(resolve, 40)); }
    assert.ok(logs.includes('Ready in')); assert.equal(real.status().worker, 'running'); assert.equal(real.status().items.length, 1);
    const ended = once(child, 'exit'); child.kill('SIGTERM'); await ended; assert.equal(real.status().worker, 'stopped');
    assert.equal(f.db.prepare('SELECT paid_amount FROM participants').get().paid_amount, 8800); assert.equal(f.db.prepare('SELECT amount FROM participant_receipts').get().amount, 8800);
  } finally { if (child && child.exitCode === null) child.kill('SIGTERM'); f.close(); }
});
