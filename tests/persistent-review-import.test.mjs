import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { createAuthStore } from '../lib/auth.ts';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';
import { encryptSnapshot, recoveryKey, withEncryptedSnapshot } from '../lib/backup-archive.ts';
import { persistentReviewSettings, verifyPersistentReviewStore } from '../lib/persistent-review.ts';
import { importPersistentReview } from '../lib/persistent-review-import.ts';
import { createPersistentMaintenanceServer } from '../lib/persistent-maintenance.ts';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'smile-initial-import-'));
  const active = join(root, 'mac/app/data/verification'), mount = join(root, 'disk');
  mkdirSync(active, { recursive: true, mode: 0o700 }); mkdirSync(mount);
  const key = randomBytes(32).toString('hex'), password = randomBytes(24).toString('base64url');
  writeFileSync(join(active, 'runtime.json'), JSON.stringify({ mfa_key: key }), { mode: 0o600 });
  writeFileSync(join(active, 'verification.json'), JSON.stringify({ kind: 'smile-verification' }), { mode: 0o600 });
  const db = new Database(join(active, 'seminars.db')); db.pragma('journal_mode=WAL');
  const auth = createAuthStore(db, key); await auth.createUser('review@example.invalid', password, 'member');
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO seminars VALUES(1,'Synthetic source event');
    CREATE TABLE participants(id INTEGER PRIMARY KEY,name TEXT,payment_status TEXT,paid_amount INTEGER); INSERT INTO participants VALUES(1,'Synthetic source person','paid',8800);
    CREATE TABLE participant_receipts(id INTEGER PRIMARY KEY,amount INTEGER,pdf BLOB); INSERT INTO participant_receipts VALUES(1,8800,X'25504446');
    CREATE TABLE event_mail_drafts(id INTEGER PRIMARY KEY,body TEXT); INSERT INTO event_mail_drafts VALUES(1,'Synthetic saved draft');
    CREATE TABLE archived_tasks(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO archived_tasks VALUES(1,'retired');
    CREATE VIEW source_view AS SELECT * FROM participant_receipts;
    CREATE TRIGGER preserve_source BEFORE UPDATE ON participant_receipts BEGIN SELECT RAISE(ABORT,'keep original'); END;`);
  const manager = createAutomaticBackup(active, { enabled: true, backupRoot: join(root, 'mac-backups') });
  const snapshot = await manager.save('manual'), archive = join(root, 'transfer.smilebackup');
  const secret = recoveryKey(password);
  await manager.withVerifiedSnapshot(snapshot, async directory => encryptSnapshot(directory, archive, secret));
  const settings = persistentReviewSettings({ SMILE_PERSISTENT_MOUNT_PATH: mount, SMILE_PERSISTENT_DATA_DIR: join(mount, 'smile/verification'), RENDER_EXTERNAL_URL: 'https://persistent.example.invalid' });
  const mountInfo = `100 1 8:1 / ${mount} rw - ext4 /dev/fixture rw`;
  return { root, active, db, key, password, mount, settings, mountInfo, archive, snapshot,
    close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('initial encrypted import keeps schema, BLOB receipts, drafts, retired records and original password/key; server backups use a disjoint disk folder', async () => {
  const f = await fixture();
  try {
    const original = readFileSync(f.archive), source = f.db.prepare('SELECT * FROM participants').all();
    const check = await importPersistentReview(f.settings, f.archive, f.password, f.mountInfo);
    const sourceManifest = readFileSync(join(f.root, 'mac-backups/automatic', createHash('sha256').update(f.active).digest('hex').slice(0, 32), f.snapshot.id, 'manifest.json'));
    assert.equal(check.version, createHash('sha256').update(sourceManifest).digest('hex')); assert.equal(check.paid_total, '8800');
    assert.deepEqual(check.counts, { events: 1, participants: 1, receipts: 1, drafts: 1, accounts: 1 });
    verifyPersistentReviewStore(f.settings, f.mountInfo);
    assert.deepEqual(readFileSync(f.archive), original); assert.deepEqual(f.db.prepare('SELECT * FROM participants').all(), source);
    assert.deepEqual(readFileSync(join(f.settings.directory, 'runtime.json')), readFileSync(join(f.active, 'runtime.json')));
    assert.equal(statSync(f.settings.directory).mode & 0o777, 0o700);
    for (const name of readdirSync(f.settings.directory)) assert.equal(statSync(join(f.settings.directory, name)).mode & 0o777, 0o600);
    const restored = new Database(join(f.settings.directory, 'seminars.db'));
    try {
      const auth = createAuthStore(restored, f.key);
      const login = await auth.login('review@example.invalid', f.password); assert.equal(login.stage, 'full');
      assert.equal(restored.prepare('SELECT amount FROM participant_receipts').get().amount, 8800);
      assert.equal(restored.prepare('SELECT body FROM event_mail_drafts').get().body, 'Synthetic saved draft');
      assert.equal(restored.prepare('SELECT state FROM archived_tasks').get().state, 'retired');
      assert.throws(() => restored.prepare('UPDATE participant_receipts SET amount=1').run(), /keep original/);
      const server = createAutomaticBackup(f.settings.directory, { enabled: true, backupRoot: f.settings.backupRoot, projectRoot: f.settings.runtime.SMILE_BACKUP_PROJECT_DIR });
      const saved = await server.save('daily'); assert.equal(saved.check.paid_total, '8800');
      assert.ok(server.status().path.startsWith(join(f.mount, 'smile-backups/automatic')));
      assert.equal(f.settings.runtime.SMILE_AUTOMATIC_BACKUP, '1');
      for (const unsafe of [f.settings.directory, join(f.settings.directory, 'inside'), f.mount]) {
        assert.throws(() => createAutomaticBackup(f.settings.directory, { enabled: true, backupRoot: unsafe, projectRoot: process.cwd() }).status());
      }
    } finally { restored.close(); }
    assert.ok(!existsSync(join(f.mount, '.smile-initial-import-lock')));
  } finally { f.close(); }
});

test('wrong password, tampering, missing mount, existing/linked destination and foreign import lock never replace existing data or bootstrap a store', async () => {
  const f = await fixture();
  try {
    const bad = join(f.root, 'tampered.smilebackup'), bytes = readFileSync(f.archive); bytes[bytes.length - 1] ^= 1; writeFileSync(bad, bytes);
    for (const [archive, password, mountInfo] of [[f.archive, 'wrong-password-12345', f.mountInfo], [bad, f.password, f.mountInfo], [f.archive, f.password, '']]) {
      await assert.rejects(importPersistentReview(f.settings, archive, password, mountInfo));
      assert.ok(!existsSync(f.settings.directory)); assert.ok(!existsSync(join(f.mount, '.smile-initial-import-lock')));
    }
    mkdirSync(join(f.mount, '.smile-initial-import-lock')); writeFileSync(join(f.mount, '.smile-initial-import-lock/foreign'), 'keep');
    await assert.rejects(importPersistentReview(f.settings, f.archive, f.password, f.mountInfo), /未完了/);
    assert.equal(readFileSync(join(f.mount, '.smile-initial-import-lock/foreign'), 'utf8'), 'keep');
    rmSync(join(f.mount, '.smile-initial-import-lock'), { recursive: true });
    mkdirSync(f.settings.directory, { recursive: true, mode: 0o700 }); writeFileSync(join(f.settings.directory, 'sentinel'), 'keep');
    await assert.rejects(importPersistentReview(f.settings, f.archive, f.password, f.mountInfo), /上書き/);
    assert.equal(readFileSync(join(f.settings.directory, 'sentinel'), 'utf8'), 'keep');
    rmSync(f.settings.directory, { recursive: true }); symlinkSync(f.active, f.settings.directory);
    await assert.rejects(importPersistentReview(f.settings, f.archive, f.password, f.mountInfo), /リンク/);
    assert.ok(f.db.prepare('SELECT id FROM participants').get());
  } finally { f.close(); }
});

test('verified archive consumers cannot leave private temporary copies behind after failure', async () => {
  const f = await fixture();
  try {
    const temporaryRoot = join(f.root, 'private-work'); mkdirSync(temporaryRoot);
    let temporary;
    await assert.rejects(withEncryptedSnapshot(f.archive, f.password, async directory => { temporary = directory; throw new Error('consumer failed'); }, temporaryRoot));
    assert.ok(temporary); assert.ok(!existsSync(temporary)); assert.deepEqual(readdirSync(temporaryRoot), []);
  } finally { f.close(); }
});

test('concurrent first imports cannot duplicate or replace the winning store', async () => {
  const f = await fixture();
  try {
    const results = await Promise.allSettled([
      importPersistentReview(f.settings, f.archive, f.password, f.mountInfo),
      importPersistentReview(f.settings, f.archive, f.password, f.mountInfo),
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    verifyPersistentReviewStore(f.settings, f.mountInfo);
    assert.deepEqual(readFileSync(join(f.active, 'runtime.json')), readFileSync(join(f.settings.directory, 'runtime.json')));
    await assert.rejects(importPersistentReview(f.settings, f.archive, f.password, f.mountInfo), /上書き/);
  } finally { f.close(); }
});

test('an interrupted file copy keeps a partial placement blocked instead of starting or replacing it', async () => {
  const f = await fixture();
  try {
    const hook = join(f.root, 'copy-failure.mjs');
    writeFileSync(hook, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const copy=fs.copyFileSync;let n=0;fs.copyFileSync=(...args)=>{if(++n===2)throw new Error('synthetic full disk');return copy(...args);};syncBuiltinESMExports();`);
    const program = `import {importPersistentReview} from ${JSON.stringify(new URL('../lib/persistent-review-import.ts', import.meta.url).href)};
      let input='';for await(const c of process.stdin)input+=c;
      try{await importPersistentReview(${JSON.stringify(f.settings)},${JSON.stringify(f.archive)},JSON.parse(input).password,${JSON.stringify(f.mountInfo)});process.exitCode=2;}catch{process.exitCode=0;}`;
    const result = spawnSync(process.execPath, ['--import', hook, '--input-type=module', '-e', program], { input: JSON.stringify({ password: f.password }), encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0);
    assert.ok(existsSync(f.settings.directory)); assert.ok(existsSync(join(f.mount, '.smile-initial-import-lock')));
    assert.throws(() => verifyPersistentReviewStore(f.settings, f.mountInfo), /未完了/);
    const remaining = readdirSync(f.settings.directory);
    await assert.rejects(importPersistentReview(f.settings, f.archive, f.password, f.mountInfo), /上書き/);
    assert.deepEqual(readdirSync(f.settings.directory), remaining);
    assert.ok(!result.stdout.includes(f.password)); assert.ok(!result.stderr.includes(f.password));
  } finally { f.close(); }
});

test('first-placement maintenance serves only a non-sensitive health response and rejects all application/upload methods', async () => {
  const server = createPersistentMaintenanceServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    assert.equal((await fetch(base + '/healthz')).status, 200);
    for (const path of ['/', '/login', '/api/seminars', '/api/auth/login', '/setup', '/healthz?upload=1']) {
      const response = await fetch(base + path, { method: 'POST', body: 'synthetic ignored input' });
      assert.equal(response.status, 503); assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.ok(!(await response.text()).includes('synthetic ignored input'));
    }
  } finally { server.close(); await once(server, 'close'); }
});
