import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';
import { recoveryKey, encryptSnapshot, inspectEncryptedSnapshot } from '../lib/backup-archive.ts';
import { connectDropbox, createDropboxBackup, dropboxAuthorization, dropboxConnectionPath, dropboxContentHash, storeDropboxConnection } from '../lib/dropbox-backup.ts';

const hash = bytes => createHash('sha256').update(bytes).digest();
const previousTemporary = process.env.TMPDIR, suiteTemporary = mkdtempSync(join(realpathSync(tmpdir()), 'smile-dropbox-suite-'));
process.env.TMPDIR = suiteTemporary;
after(() => { if (previousTemporary === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTemporary; rmSync(suiteTemporary, { recursive: true, force: true }); });
function contentHash(bytes) { const outer = createHash('sha256'); for (let at = 0; at < bytes.length; at += 4194304) outer.update(hash(bytes.subarray(at, at + 4194304))); return outer.digest('hex'); }
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'smile-dbx-test-')), active = join(root, 'app/data/verification'), backupRoot = join(root, 'SmileBackups'); mkdirSync(active, { recursive: true });
  const runtimeKey = randomBytes(32).toString('hex'); writeFileSync(join(active, 'runtime.json'), JSON.stringify({ mfa_key: runtimeKey })); writeFileSync(join(active, 'verification.json'), JSON.stringify({ kind: 'smile-verification' }));
  const db = new Database(join(active, 'seminars.db')); db.pragma('journal_mode=WAL');
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY,name TEXT);INSERT INTO seminars VALUES(1,'Private event');CREATE TABLE participants(id INTEGER PRIMARY KEY,name TEXT,amount_due INTEGER,paid_amount INTEGER,payment_status TEXT);INSERT INTO participants VALUES(1,'Private participant',8000,8800,'paid');CREATE TABLE participant_receipts(id INTEGER PRIMARY KEY,amount INTEGER,pdf BLOB);INSERT INTO participant_receipts VALUES(1,8800,X'25504446');CREATE TABLE event_mail_drafts(id INTEGER,fields_json TEXT);INSERT INTO event_mail_drafts VALUES(1,'Private draft');CREATE TABLE auth_users(id INTEGER,password_hash TEXT,mfa_secret TEXT);INSERT INTO auth_users VALUES(1,'Private password hash',NULL);`);
  let now = new Date('2026-12-20T05:00:00.000Z'); const manager = createAutomaticBackup(active, { enabled: true, backupRoot, now: () => now });
  const password = 'Private recovery password ' + randomBytes(12).toString('hex'), secret = recoveryKey(password), connection = { client_id: 'FAKEAPPKEY123456', refresh_token: 'PRIVATE-REFRESH-TOKEN', namespace: '123456', folder_id: 'id:sharedroot', folder: '/smileバックアップ', shared_folder_id: '67890', ...secret };
  const remote = new Map(), calls = [], sessions = new Map(); let sequence = 0;
  const flags = { failDownload: false, badHash: false, noSharing: false, unauthorized: false, tamper: false, quota: false, inherited: false, readOnly: false, parentId: null, ownAndParent: false };
  const folder = () => ({ '.tag': 'folder', id: connection.folder_id, path_display: connection.folder, path_lower: connection.folder.toLowerCase(), sharing_info: flags.noSharing ? undefined : { read_only: flags.readOnly, ...(flags.ownAndParent ? { shared_folder_id: connection.shared_folder_id, parent_shared_folder_id: '999999' } : flags.inherited ? { parent_shared_folder_id: flags.parentId ?? connection.shared_folder_id } : { shared_folder_id: connection.shared_folder_id }) } });
  function save(path, bytes) { const name = path.slice(path.lastIndexOf('/') + 1); const data = { id: 'id:file_' + (++sequence), rev: 'revision_' + sequence, name, size: bytes.length, content_hash: contentHash(bytes), path_lower: connection.folder.toLowerCase() + '/' + name, bytes, path }; remote.set(data.id, data); return data; }
  const publicMeta = (file, tagged = false) => { const { bytes, path, ...meta } = file; void bytes; void path; return { ...(tagged ? { '.tag': 'file' } : {}), ...meta, ...(flags.badHash ? { content_hash: '0'.repeat(64) } : {}) }; };
  async function fetcher(url, options) {
    calls.push({ url, options }); const body = options.body instanceof URLSearchParams ? options.body : typeof options.body === 'string' ? JSON.parse(options.body) : null;
    if (url.endsWith('/oauth2/token')) return flags.unauthorized ? json({ error: 'PRIVATE PROVIDER DETAIL' }, 401) : json({ access_token: 'PRIVATE-ACCESS-TOKEN', refresh_token: connection.refresh_token });
    assert.equal(options.headers.Authorization, 'Bearer PRIVATE-ACCESS-TOKEN'); assert.equal(options.redirect, 'error');
    if (url.endsWith('/users/get_current_account')) return json({ root_info: { root_namespace_id: connection.namespace } });
    if (url.endsWith('/files/get_metadata')) {
      if (body.path === connection.folder_id || body.path === connection.folder) return json(folder());
      const found = remote.get(body.path) ?? [...remote.values()].find(row => row.path === body.path); return found ? json(publicMeta(found, true)) : json({ error_summary: 'path/not_found/..', error: { '.tag': 'path', path: { '.tag': 'not_found' } } }, 409);
    }
    const arg = options.headers['Dropbox-API-Arg'] ? JSON.parse(options.headers['Dropbox-API-Arg']) : null;
    if (url.endsWith('/files/upload')) { if (flags.quota) return json({ error: 'PRIVATE QUOTA DETAIL' }, 409); assert.equal(arg.mode, 'add'); assert.equal(arg.autorename, false); assert.equal(arg.strict_conflict, true); return json(publicMeta(save(arg.path, Buffer.from(options.body)))); }
    if (url.endsWith('/files/upload_session/start')) { sessions.set('SESSION1', Buffer.from(options.body)); return json({ session_id: 'SESSION1' }); }
    if (url.endsWith('/files/upload_session/append_v2') || url.endsWith('/files/upload_session/finish')) {
      const existing = sessions.get(arg.cursor.session_id); assert.equal(arg.cursor.offset, existing.length); const next = Buffer.concat([existing, Buffer.from(options.body)]); sessions.set(arg.cursor.session_id, next);
      if (url.endsWith('/finish')) return json(publicMeta(save(arg.commit.path, next))); return json(null);
    }
    if (url.endsWith('/files/download')) { if (flags.failDownload) return json({}, 503); const found = remote.get(arg.path); const bytes = Buffer.from(found.bytes); if (flags.tamper) bytes[bytes.length - 1] ^= 1; return new Response(bytes, { status: 200, headers: { 'Dropbox-API-Result': JSON.stringify(publicMeta(found)).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')) } }); }
    if (url.endsWith('/files/delete_v2')) { const found = remote.get(body.path); assert.equal(body.parent_rev, found.rev); remote.delete(found.id); return json({ metadata: publicMeta(found) }); }
    throw new Error('Unexpected mock Dropbox route');
  }
  const service = createDropboxBackup(active, { manager, backupRoot, fetcher, now: () => now });
  const configure = () => storeDropboxConnection(active, connection, backupRoot);
  const rows = () => JSON.stringify(['seminars','participants','participant_receipts','event_mail_drafts','auth_users'].map(table => db.prepare('SELECT * FROM '+table).all()));
  return { root, active, backupRoot, db, manager, password, secret, runtimeKey, connection, configure, service, remote, flags, calls, fetcher, folder, rows, now: value => { now = new Date(value); }, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}
test('encrypted snapshot includes all records/settings and restores with a shared recovery password; wrong password and tampering cannot leave extracted files', async () => {
  const f = fixture(); try {
    const saved = await f.manager.save('daily'), archive = join(f.root, 'snapshot.smilebackup'), before = f.rows();
    await f.manager.withVerifiedSnapshot(saved, directory => encryptSnapshot(directory, archive, f.secret));
    const bytes = readFileSync(archive); for (const value of [f.runtimeKey, 'Private participant', 'Private draft', f.password]) assert.ok(!bytes.includes(Buffer.from(value)));
    const result = await inspectEncryptedSnapshot(archive, f.password); assert.equal(result.paid_total, '8800'); assert.equal(result.counts.drafts, 1); assert.equal(result.counts.receipts, 1); assert.equal(lstatSync(archive).mode & 0o777, 0o600);
    await assert.rejects(inspectEncryptedSnapshot(archive, 'wrong password that is long enough')); const changed = Buffer.from(bytes); changed[changed.length - 1] ^= 1; writeFileSync(archive, changed); await assert.rejects(inspectEncryptedSnapshot(archive, f.password));
    assert.equal(f.rows(), before); assert.equal(readdirSync(tmpdir()).filter(name => name.startsWith('smile-dropbox-restore-')).length, 0);
  } finally { f.close(); }
});
test('unconfigured Dropbox sends nothing; successful upload is encrypted, downloaded, decrypted and fully compared without changing live records', async () => {
  const f = fixture(); try {
    assert.equal((await f.service.sync()).configured, false); assert.equal(f.calls.length, 0); const before = f.rows(); const path = f.configure(); assert.equal(lstatSync(path).mode & 0o777, 0o600);
    const result = await f.service.sync(); assert.equal(result.latest.check.paid_total, '8800'); assert.equal(result.latest.check.counts.accounts, 1); assert.equal(result.failed_at, null); assert.equal(f.remote.size, 1); assert.equal(f.rows(), before);
    const record = [...f.remote.values()][0]; for (const value of [f.runtimeKey, 'Private participant', f.password]) assert.ok(!record.bytes.includes(Buffer.from(value)));
    const publicText = JSON.stringify(result); for (const secret of [f.runtimeKey, f.secret.key, f.password, f.connection.refresh_token, 'PRIVATE-ACCESS-TOKEN']) assert.ok(!publicText.includes(secret));
    const count = f.calls.length; await f.service.sync(); assert.equal(f.calls.length, count); assert.equal(f.remote.size, 1);
    assert.ok(f.calls.every(call => call.url.startsWith('https://api.dropboxapi.com/') || call.url.startsWith('https://content.dropboxapi.com/')));
  } finally { f.close(); }
});
test('post-upload interruption retries the existing immutable file, clears failure only after successful restore, and never overwrites it', async () => {
  const f = fixture(); try {
    f.configure(); f.flags.failDownload = true; await assert.rejects(f.service.sync()); assert.equal(f.remote.size, 1); assert.equal(f.service.status().latest, null); assert.ok(f.service.status().failed_at);
    const previous = [...f.remote.values()][0].bytes; f.flags.failDownload = false; const result = await f.service.sync(); assert.equal(result.failed_at, null); assert.equal(result.latest.check.records_match, true); assert.equal(f.remote.size, 1); assert.deepEqual([...f.remote.values()][0].bytes, previous);
    assert.equal(f.calls.filter(call => call.url.endsWith('/files/upload')).length, 1);
  } finally { f.close(); }
});
test('OAuth PKCE offline flow binds a writable shared folder and stores no password, while folder/account access failures stay private', async () => {
  const f = fixture(); try {
    const auth = dropboxAuthorization(f.connection.client_id), url = new URL(auth.url); assert.equal(url.origin, 'https://www.dropbox.com'); assert.equal(url.searchParams.get('token_access_type'), 'offline'); assert.equal(url.searchParams.get('code_challenge'), hash(Buffer.from(auth.verifier)).toString('base64url')); assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    const connected = await connectDropbox({ client_id: f.connection.client_id, code: 'PRIVATE CODE', verifier: auth.verifier, folder: f.connection.folder }, f.fetcher); assert.equal(connected.folder_id, f.connection.folder_id); assert.equal(connected.namespace, '123456');
    f.configure(); assert.ok(!readFileSync(dropboxConnectionPath(f.active, f.backupRoot), 'utf8').includes(f.password)); assert.throws(f.configure, /設定済み/);
    f.flags.noSharing = true; await assert.rejects(connectDropbox({ client_id: f.connection.client_id, code: 'PRIVATE CODE', verifier: auth.verifier, folder: f.connection.folder }, f.fetcher), /共有フォルダ/);
    f.flags.unauthorized = true; await assert.rejects(f.service.sync(), error => !error.message.includes('PRIVATE'));
  } finally { f.close(); }
});
test('research-group child folder inherits sharing from its parent during setup and every save, with encrypted restore and live data retained', async () => {
  const f = fixture(); try {
    f.connection.folder = '/歯周基本治療研究会/smileバックアップ'; f.flags.inherited = true;
    const before = f.rows(), auth = dropboxAuthorization(f.connection.client_id);
    const connected = await connectDropbox({ client_id: f.connection.client_id, code: 'PRIVATE CODE', verifier: auth.verifier, folder: f.connection.folder }, f.fetcher);
    assert.equal(connected.shared_folder_id, f.connection.shared_folder_id); assert.equal(connected.folder, f.connection.folder);
    storeDropboxConnection(f.active, { ...connected, ...f.secret }, f.backupRoot);
    const saved = await f.service.sync(); assert.equal(saved.folder, f.connection.folder); assert.equal(saved.latest.check.paid_total, '8800'); assert.equal(saved.latest.check.counts.receipts, 1);
    assert.ok([...f.remote.values()][0].path_lower.startsWith('/歯周基本治療研究会/smileバックアップ/')); assert.equal(f.rows(), before);
  } finally { f.close(); }
});
test('inherited read-only access and a changed parent share are rejected, while an explicit child share takes priority over its parent', async () => {
  const f = fixture(); try {
    f.connection.folder = '/歯周基本治療研究会/smileバックアップ'; f.flags.inherited = true; f.flags.readOnly = true;
    const input = { client_id: f.connection.client_id, code: 'PRIVATE CODE', verifier: dropboxAuthorization(f.connection.client_id).verifier, folder: f.connection.folder };
    await assert.rejects(connectDropbox(input, f.fetcher), /共有フォルダ/); assert.equal(f.remote.size, 0);
    f.flags.readOnly = false; f.configure(); f.flags.parentId = '111111'; await assert.rejects(f.service.sync()); assert.equal(f.remote.size, 0);
    f.flags.ownAndParent = true; const connected = await connectDropbox(input, f.fetcher); assert.equal(connected.shared_folder_id, f.connection.shared_folder_id);
    const saved = await f.service.sync(); assert.equal(saved.latest.check.records_match, true);
  } finally { f.close(); }
});
test('content hash uses 4 MiB blocks and files over the small-upload limit use a committed upload session before download verification', async () => {
  const f = fixture(); try {
    const bytes = randomBytes(9 * 1024 * 1024 + 17), sample = join(f.root, 'sample'); writeFileSync(sample, bytes); assert.equal(dropboxContentHash(sample), contentHash(bytes));
    f.db.prepare('UPDATE participant_receipts SET pdf=?').run(bytes); f.configure(); const result = await f.service.sync(); assert.equal(result.latest.check.counts.receipts, 1);
    assert.ok(f.calls.some(call => call.url.endsWith('/files/upload_session/start'))); assert.ok(f.calls.some(call => call.url.endsWith('/files/upload_session/finish'))); assert.equal(f.remote.size, 1);
  } finally { f.close(); }
});
test('30-day remote retention waits for a verified new copy and deletes only recorded unchanged IDs under the pinned shared folder', async () => {
  const f = fixture(); try {
    f.configure(); await f.service.sync(); const old = [...f.remote.values()][0];
    const unrelated = { ...old, id: 'id:unrelated', name: 'manual.zip', path_lower: '/smileバックアップ/manual.zip' }; f.remote.set(unrelated.id, unrelated);
    f.now('2027-01-21T05:00:00.000Z'); await f.manager.save('daily'); f.flags.failDownload = true; await assert.rejects(f.service.sync()); assert.ok(f.remote.has(old.id));
    f.flags.failDownload = false; await f.service.sync(); assert.equal(f.remote.has(old.id), false); assert.ok(f.remote.has(unrelated.id));
    const fresh = [...f.remote.values()].find(row => row.id !== unrelated.id); fresh.rev = 'modified-outside-app';
    f.now('2027-03-01T05:00:00.000Z'); await f.manager.save('daily'); await f.service.sync(); assert.ok(f.remote.has(fresh.id)); assert.equal(f.service.status().cleanup_pending, true);
  } finally { f.close(); }
});
test('changed shared-folder permissions, wrong remote bytes, linked settings, and simultaneous attempts cannot report a new success', async () => {
  const f = fixture(); try {
    const path = f.configure(), before = f.rows(); f.flags.noSharing = true; await assert.rejects(f.service.sync()); assert.equal(f.remote.size, 0); f.flags.noSharing = false;
    f.flags.badHash = true; await assert.rejects(f.service.sync()); assert.equal(f.service.status().latest, null); f.flags.badHash = false;
    f.flags.tamper = true; await assert.rejects(f.service.sync()); assert.equal(f.service.status().latest, null); f.flags.tamper = false;
    const pending = f.service.sync(); await assert.rejects(f.service.sync(), /実行中/); await pending;
    assert.equal(f.rows(), before); assert.equal(f.service.status().latest.check.paid_total, '8800');
    const original = readFileSync(path); rmSync(path); const alternate = join(f.root, 'config'); writeFileSync(alternate, original, { mode: 0o600 }); symlinkSync(alternate, path); assert.throws(() => f.service.status(), /リンク/);
  } finally { f.close(); }
});
test('Mac OS linked temporary directory works for private staging, encryption, download and isolated restore without changing selected-path link guards', async () => {
  const f = fixture(), previous = process.env.TMPDIR; try {
    const physical = join(f.root, 'private-var'), alias = join(f.root, 'var'); mkdirSync(physical); symlinkSync(physical, alias); process.env.TMPDIR = alias;
    f.configure(); const result = await f.service.sync(); assert.equal(result.latest.check.paid_total, '8800'); assert.deepEqual(readdirSync(physical), []);
    const backupAlias = join(f.root, 'backup-alias'); symlinkSync(f.backupRoot, backupAlias); assert.throws(() => createDropboxBackup(f.active, { manager: f.manager, backupRoot: backupAlias }).status(), /リンク/);
  } finally { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous; f.close(); }
});
test('stopping the actual backup worker aborts pending Dropbox I/O and releases its private locks while retaining local data', async () => {
  const f = fixture(); let child;
  try {
    f.configure(); const before = f.rows(), ready = join(f.root, 'request-ready'), preload = join(f.root, 'pending-fetch.mjs');
    writeFileSync(preload, `import {writeFileSync} from 'node:fs';globalThis.fetch=async(_input,options)=>{writeFileSync(${JSON.stringify(ready)},'pending');return new Promise((_resolve,reject)=>{const hold=setInterval(()=>{},1000);const abort=()=>{clearInterval(hold);reject(new Error('synthetic abort'))};if(options.signal.aborted)abort();else options.signal.addEventListener('abort',abort,{once:true})})};`);
    child = spawn(process.execPath, ['scripts/automatic-backup.mjs'], { env: { ...process.env, SMILE_AUTOMATIC_BACKUP: '1', SMILE_VERIFICATION_MODE: '1', SMILE_VERIFICATION_EPHEMERAL: '0', SMILE_DATA_DIR: f.active, SMILE_REVIEW_BACKUP_ROOT: f.backupRoot, NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + pathToFileURL(preload).href].filter(Boolean).join(' ') }, stdio: 'ignore' });
    for (let i = 0; i < 150 && !existsSync(ready); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(existsSync(ready), true); const exited = once(child, 'exit'); child.kill('SIGTERM');
    let timer; try { await Promise.race([exited, new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error('worker did not abort network request')),3000);})]); } finally { clearTimeout(timer); }
    assert.equal(f.manager.status().worker, 'stopped'); assert.equal(existsSync(dropboxConnectionPath(f.active, f.backupRoot) + '.lock'), false); assert.equal(f.rows(), before); assert.equal(f.remote.size, 0);
  } finally { if (child && child.exitCode === null) { const exited = once(child,'exit'); child.kill('SIGKILL'); await exited; } f.close(); }
});
