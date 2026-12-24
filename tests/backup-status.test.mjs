import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { createBackupInspector } from '../lib/backup-status.ts';
const key = 'b'.repeat(64);
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'smile-backup-test-')), active = join(root, 'verification'), backups = join(root, '.review-backups');
  mkdirSync(active); writeFileSync(join(active, 'verification.json'), JSON.stringify({ kind: 'smile-verification' }));
  const inspector = createBackupInspector(active, true);
  function settings(path) { writeFileSync(join(path, 'runtime.json'), JSON.stringify({ mfa_key: key })); writeFileSync(join(path, 'verification.json'), JSON.stringify({ kind: 'smile-verification' })); }
  function add(id = 'lunch-list-AbCdEf') {
    const path = join(backups, id); mkdirSync(path, { recursive: true }); settings(path);
    const db = new Database(join(path, 'seminars.db')); db.pragma('journal_mode=WAL');
    db.exec("CREATE TABLE seminars(id INTEGER);CREATE TABLE participants(id INTEGER,name TEXT);CREATE TABLE participant_receipts(id INTEGER,amount INTEGER);INSERT INTO seminars VALUES(1);INSERT INTO participants VALUES(1,'Private participant marker');INSERT INTO participant_receipts VALUES(1,8800)"); db.close();
    return path;
  }
  const hashes = path => Object.fromEntries(readdirSync(path, { recursive: true }).filter(p => statSync(join(path, p)).isFile()).map(p => [p, createHash('sha256').update(readFileSync(join(path, p))).digest('hex')]));
  return { root, active, backups, inspector, add, settings, hashes, close: () => rmSync(root, { recursive: true, force: true }) };
}
test('backup list and integrity inspection do not change any original bytes or create WAL files and never expose secret/participant contents', () => {
  const f = fixture(); try {
    f.add(); const before = f.hashes(f.root), entries = f.inspector.list();
    assert.equal(entries.items.length, 1); assert.equal(entries.items[0].files.runtime, 'present'); assert.equal(entries.supported, true);
    const row = entries.items[0], result = f.inspector.inspect({ id: row.id, version: row.version });
    assert.equal(result.database, 'ok'); assert.equal(result.settings, 'ok'); assert.deepEqual(result.counts, { events: 1, participants: 1, receipts: 1 });
    assert.ok(!JSON.stringify([entries, result]).includes(key)); assert.ok(!JSON.stringify([entries, result]).includes('Private participant marker'));
    assert.deepEqual(f.hashes(f.root), before); assert.ok(!readdirSync(join(f.backups, row.id)).some(n => /-(wal|shm)$/.test(n)));
    assert.deepEqual(readdirSync(tmpdir()).filter(n => /^smile-backup-check-[A-Za-z0-9]{6}$/.test(n)), []);
  } finally { f.close(); }
});
test('missing, corrupt, wrong settings, unconfirmed contents and old schema are distinguished without guessing zero or restore safety', () => {
  const f = fixture(); try {
    const path = f.add(); rmSync(join(path, 'runtime.json')); const row = f.inspector.list().items[0];
    assert.equal(row.files.runtime, 'missing'); const incomplete = f.inspector.inspect({ id: row.id, version: row.version }); assert.equal(incomplete.database, 'ok'); assert.equal(incomplete.settings, 'incomplete');
    writeFileSync(join(path, 'seminars.db'), 'Not a database: private error value'); const corrupt = f.inspector.list().items[0], failed = f.inspector.inspect({ id: corrupt.id, version: corrupt.version }); assert.equal(failed.database, 'failed'); assert.equal(failed.counts.receipts, null); assert.ok(!JSON.stringify(failed).includes('private error value'));
    rmSync(join(path, 'seminars.db')); let db = new Database(join(path, 'seminars.db')); db.exec('CREATE TABLE seminars(id INTEGER)'); db.close(); const old = f.inspector.list().items[0], result = f.inspector.inspect({ id: old.id, version: old.version }); assert.equal(result.database, 'ok'); assert.equal(result.counts.events, 0); assert.equal(result.counts.participants, null);
    writeFileSync(join(path, 'seminars.db-wal'), 'do not include incomplete WAL'); const sidecar = f.inspector.list().items[0]; assert.equal(f.inspector.inspect({ id: sidecar.id, version: sidecar.version }).database, 'unavailable');
  } finally { f.close(); }
});
test('directory traversal, arbitrary paths, symlinks, unmarked environment and stale copies cannot be inspected', () => {
  const f = fixture(); try {
    const path = f.add(), row = f.inspector.list().items[0];
    for (const body of [null, {}, { id: '../verification', version: row.version }, { id: row.id, version: row.version, path: '/etc/passwd' }, { id: row.id, version: 'x' }]) assert.throws(() => f.inspector.inspect(body), { status: 400 });
    assert.throws(() => f.inspector.inspect({ id: 'missing-AbCdEf', version: row.version }), { status: 404 });
    writeFileSync(join(path, 'runtime.json'), '{}'); assert.throws(() => f.inspector.inspect({ id: row.id, version: row.version }), { status: 409 });
    const now = f.inspector.list().items[0]; rmSync(join(path, 'seminars.db')); symlinkSync(join(f.active, 'verification.json'), join(path, 'seminars.db')); const blocked = f.inspector.list().items[0]; assert.equal(blocked.files.database, 'blocked'); assert.equal(f.inspector.inspect({ id: blocked.id, version: blocked.version }).database, 'unavailable');
    assert.throws(() => f.inspector.inspect({ id: now.id, version: now.version }), { status: 409 });
    symlinkSync(f.active, join(f.backups, 'outside-AbCdEf')); assert.equal(f.inspector.list().items.length, 1);
    rmSync(f.backups, { recursive: true }); symlinkSync(f.active, f.backups); assert.throws(() => f.inspector.list(), { status: 409 });
    assert.equal(createBackupInspector(f.active, false).list().supported, false); rmSync(join(f.active, 'verification.json')); assert.equal(f.inspector.list().supported, false);
  } finally { f.close(); }
});
test('listing newest 50 copies is deterministic, includes missing DB and does not create absent backup directories', () => {
  const f = fixture(); try {
    assert.deepEqual(f.inspector.list().items, []); assert.deepEqual(readdirSync(f.root), ['verification']);
    for (let i = 0; i < 52; i++) { const path = join(f.backups, `sample-${String(i).padStart(6, '0')}`); mkdirSync(path, { recursive: true }); f.settings(path); const date = new Date(1700000000000 + i * 1000); utimesSync(path, date, date); }
    const result = f.inspector.list(); assert.equal(result.items.length, 50); assert.equal(result.limited, true); assert.equal(result.items[0].id, 'sample-000051'); assert.equal(result.items[0].files.database, 'missing');
  } finally { f.close(); }
});

test('updater integrity validation leaves an empty WAL and SHM cache; inspection still reads the complete main DB and retains every file', () => {
  const f = fixture(); try {
    const path = f.add(), copy = new Database(join(path, 'seminars.db'), { readonly: true, fileMustExist: true });
    assert.equal(copy.pragma('integrity_check', { simple: true }), 'ok'); copy.close();
    assert.equal(statSync(join(path, 'seminars.db-wal')).size, 0);
    assert.ok(statSync(join(path, 'seminars.db-shm')).size > 0);
    const before = f.hashes(f.root), row = f.inspector.list().items[0];
    const result = f.inspector.inspect({ id: row.id, version: row.version });
    assert.equal(result.database, 'ok'); assert.deepEqual(result.counts, { events: 1, participants: 1, receipts: 1 });
    assert.deepEqual(f.hashes(f.root), before);
  } finally { f.close(); }
});
test('nonempty WAL, rollback journals and linked cache files remain unconfirmed instead of ignoring possibly missing data', () => {
  const f = fixture(); try {
    const path = f.add(), inspect = () => { const row = f.inspector.list().items[0]; return f.inspector.inspect({ id: row.id, version: row.version }); };
    writeFileSync(join(path, 'seminars.db-wal'), 'pending or malformed transaction');
    let before = f.hashes(f.root); assert.equal(inspect().database, 'unavailable'); assert.deepEqual(f.hashes(f.root), before);
    writeFileSync(join(path, 'seminars.db-wal'), ''); writeFileSync(join(path, 'seminars.db-journal'), 'unconfirmed rollback journal');
    before = f.hashes(f.root); assert.equal(inspect().database, 'unavailable'); assert.deepEqual(f.hashes(f.root), before);
    rmSync(join(path, 'seminars.db-journal')); symlinkSync(join(f.active, 'verification.json'), join(path, 'seminars.db-shm'));
    assert.equal(inspect().database, 'unavailable');
  } finally { f.close(); }
});
