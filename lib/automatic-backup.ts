import { createHash, randomBytes, createDecipheriv } from 'node:crypto';
import { chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, parse, resolve, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { TaskError } from '../types/task.ts';
import type { AutomaticBackupItem, AutomaticBackupStatus, RestoreCheck } from '../types/automatic-backup.ts';

const kind = 'smile-automatic-backup-v1';
const required = ['seminars.db', 'runtime.json', 'verification.json'];
const optional = 'review-restart.json';
const idPattern = /^daily-\d{8}-[a-f0-9]{16}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const day = (date: Date) => new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 10);
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
type Digest = { schema: string; rows: Record<string, { count: number; hash: string }> };
type Manifest = { kind: string; source: string; id: string; created_at: string; day: string; reason: 'daily' | 'manual'; files: Record<string, string>; digest: Digest };
const fail = (message = 'バックアップを完了できませんでした。保存先の空き容量・権限とデータを確認してください。', status = 409): never => { throw new TaskError(message, status); };
function noLinks(path: string) {
  const absolute = resolve(path); let current = parse(absolute).root;
  for (const part of absolute.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    try { if (lstatSync(current).isSymbolicLink()) fail('リンクを含む保存先は扱えません。元のフォルダを使用してください。'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  }
}
function file(path: string, limit = 16384) {
  noLinks(path); const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) fail('通常のファイルではないか、確認できる容量を超えています。');
  return stat;
}
function json(path: string) {
  file(path, 262144); const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  return value as Record<string, unknown>;
}
function atomicJson(path: string, value: unknown) {
  noLinks(path); const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    const descriptor = openSync(temporary, 'r'); try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}
function checkDb(db: Database.Database) {
  db.pragma('trusted_schema=OFF'); db.pragma('query_only=ON');
  if (db.pragma('integrity_check(1)', { simple: true }) !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) fail('データの整合性を確認できませんでした。現在のデータは置き換えていません。');
}
function digest(db: Database.Database): Digest {
  const schema = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' OR name='sqlite_sequence' ORDER BY type,name").all();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name NOT LIKE 'sqlite_%' OR name='sqlite_sequence') ORDER BY name").all() as { name: string }[];
  const rows = Object.fromEntries(tables.map(({ name }) => {
    const statement = db.prepare(`SELECT * FROM ${quote(name)}`); statement.safeIntegers(true);
    const hashes: string[] = [];
    for (const row of statement.iterate()) hashes.push(hash(JSON.stringify(row, (_key, value) => typeof value === 'bigint' ? { integer: value.toString() } : value)));
    return [name, { count: hashes.length, hash: hash(JSON.stringify(hashes.sort())) }];
  }));
  for (const table of ['seminars', 'participants', 'participant_receipts', 'auth_users']) if (!rows[table]) fail('復元確認に必要なデータ項目がありません。');
  return { schema: hash(JSON.stringify(schema)), rows };
}
function settings(directory: string) {
  const runtime = json(join(directory, 'runtime.json')), marker = json(join(directory, 'verification.json'));
  if (marker.kind !== 'smile-verification' || typeof runtime.mfa_key !== 'string' || !hashPattern.test(runtime.mfa_key)) fail('確認用の識別設定・ログイン設定を確認できません。');
  return runtime.mfa_key as string;
}
function checkMfa(db: Database.Database, key: string) {
  const columns = db.prepare('PRAGMA table_info(auth_users)').all() as { name: string }[];
  if (!columns.some(row => row.name === 'mfa_secret')) return;
  for (const row of db.prepare('SELECT mfa_secret FROM auth_users WHERE mfa_secret IS NOT NULL').iterate() as Iterable<{ mfa_secret: string }>) {
    if (typeof row.mfa_secret !== 'string' || !/^[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]+$/.test(row.mfa_secret)) fail('保存されたログイン情報を確認できません。');
    const [iv, tag, encrypted] = row.mfa_secret.split(':').map(value => Buffer.from(value, 'hex'));
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv); decipher.setAuthTag(tag);
    const secret = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    try { if (!/^[A-Z2-7]+$/.test(secret.toString('utf8'))) fail('保存されたログイン情報を確認できません。'); }
    finally { secret.fill(0); }
  }
}
function sumPaid(db: Database.Database) {
  const columns = db.prepare('PRAGMA table_info(participants)').all() as { name: string }[];
  if (!['paid_amount', 'payment_status'].every(name => columns.some(row => row.name === name))) return null;
  const statement = db.prepare("SELECT paid_amount FROM participants WHERE payment_status='paid' AND paid_amount IS NOT NULL"); statement.safeIntegers(true);
  let sum = BigInt(0);
  for (const row of statement.iterate() as Iterable<{ paid_amount: bigint }>) { if (typeof row.paid_amount !== 'bigint' || row.paid_amount < BigInt(0)) fail(); sum += row.paid_amount; }
  return sum.toString();
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; } };

/** Verify an extracted, private recovery copy. Never initializes application tables. */
export function inspectRestoredSnapshot(directory: string): RestoreCheck {
  const m = json(join(directory, 'manifest.json')) as unknown as Manifest;
  if (m.kind !== kind || typeof m.id !== 'string' || !idPattern.test(m.id) || typeof m.source !== 'string' || !hashPattern.test(m.source) || !m.files || typeof m.files !== 'object' || Array.isArray(m.files)) fail('復元コピーの識別情報を確認できません。');
  const names = Object.keys(m.files);
  if (required.some(name => !names.includes(name)) || names.some(name => ![...required, optional].includes(name) || !hashPattern.test(m.files[name])) || readdirSync(directory).some(name => name !== 'manifest.json' && !names.includes(name))) fail('復元コピーの保存範囲を確認できません。');
  for (const name of names) { const path = join(directory, name); file(path, name.endsWith('.db') ? 256 * 1024 * 1024 : 16384); if (hash(readFileSync(path)) !== m.files[name]) fail('復元コピーが保存時点と一致しません。'); }
  const key = settings(directory); let db: Database.Database | undefined;
  try {
    db = new Database(join(directory, 'seminars.db'), { readonly: true, fileMustExist: true }); checkDb(db); const actual = digest(db);
    if (JSON.stringify(actual) !== JSON.stringify(m.digest)) fail('復元した記録・DB定義が保存時点と一致しません。');
    checkMfa(db, key); const count = (name: string) => actual.rows[name]?.count ?? 0;
    return { id: m.id, version: hash(readFileSync(join(directory, 'manifest.json'))), checked_at: new Date().toISOString(), tables: Object.keys(actual.rows).length,
      counts: { events: count('seminars'), participants: count('participants'), receipts: count('participant_receipts'), drafts: count('event_mail_drafts'), accounts: count('auth_users') }, paid_total: sumPaid(db), records_match: true, settings_match: true };
  } finally { db?.close(); }
}

/** Only this marked local review instance. The browser never selects filesystem paths. */
export function createAutomaticBackup(directory: string, options: { enabled: boolean; backupRoot?: string; projectRoot?: string; storage?: 'local' | 'server'; now?: () => Date }) {
  const active = resolve(directory), project = resolve(options.projectRoot ?? dirname(dirname(active)));
  const source = hash(active), clock = options.now ?? (() => new Date());
  const base = resolve(options.backupRoot ?? join(homedir(), 'SmileBackups'));
  const root = join(base, 'automatic', source.slice(0, 32));
  function supported() {
    if (!options.enabled) fail('この環境の自動保存は未起動です。Macでは scripts/review-mac.sh で起動してください。');
    if (base === project || base.startsWith(project + sep) || project.startsWith(base + sep)) fail('自動保存先はシステム本体とは別の専用フォルダにしてください。');
    if (base === active || base.startsWith(active + sep) || active.startsWith(base + sep)) fail('自動保存先と現在のデータは別の専用フォルダにしてください。');
    noLinks(active); noLinks(root); settings(active);
    if (!file(join(active, 'seminars.db'), 256 * 1024 * 1024).size) fail('保存するデータが見つかりません。');
    for (const name of ['seminars.db-wal', 'seminars.db-shm', 'seminars.db-journal']) if (existsSync(join(active, name))) file(join(active, name), 256 * 1024 * 1024);
    if (existsSync(join(active, 'seminars.db-journal'))) fail('データ処理途中の補助ファイルがあります。完了後に再確認してください。');
  }
  function owned(create = false) {
    noLinks(root);
    if (!existsSync(root)) {
      if (!create) return false;
      mkdirSync(root, { recursive: true, mode: 0o700 }); chmodSync(root, 0o700);
    }
    if (!lstatSync(root).isDirectory()) fail('自動保存先がフォルダではありません。');
    const ownerFile = join(root, 'owner.json');
    if (!existsSync(ownerFile)) {
      if (!create || readdirSync(root).length) fail('自動保存先をこのシステム専用と確認できません。既存のファイルは変更していません。');
      writeFileSync(ownerFile, JSON.stringify({ kind, source }), { flag: 'wx', mode: 0o600 });
    }
    const owner = json(ownerFile); if (owner.kind !== kind || owner.source !== source) fail('別のシステムの保存先は使用しません。');
    return true;
  }
  async function locked<T>(run: () => Promise<T>): Promise<T> {
    supported(); owned(true); const lock = join(root, '.operation-lock'), token = randomBytes(16).toString('hex');
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      noLinks(lock); const ownerFile = join(lock, 'owner.json');
      let stale = false;
      if (existsSync(ownerFile)) { const owner = json(ownerFile); stale = typeof owner.pid === 'number' && Number.isSafeInteger(owner.pid) && owner.pid > 0 && !alive(owner.pid); }
      else stale = Date.now() - lstatSync(lock).mtimeMs > 600000;
      if (!stale || readdirSync(lock).some(name => name !== 'owner.json')) fail('別のバックアップ処理が実行中です。少し待って再確認してください。', 409);
      if (existsSync(ownerFile)) { file(ownerFile); rmSync(ownerFile); } rmSync(lock, { recursive: true });
      mkdirSync(lock, { mode: 0o700 });
    }
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, token }), { flag: 'wx', mode: 0o600 });
    try { return await run(); }
    catch (error) {
      atomicJson(join(root, 'last-failure.json'), { at: clock().toISOString() });
      if (error instanceof TaskError) throw error; return fail();
    } finally {
      if (json(join(lock, 'owner.json')).token === token) rmSync(lock, { recursive: true });
    }
  }
  function manifest(id: string): Manifest {
    if (!idPattern.test(id)) fail('確認するバックアップの指定が不正です。', 400);
    const path = join(root, id); noLinks(path);
    const m = json(join(path, 'manifest.json')) as unknown as Manifest;
    if (m.kind !== kind || m.source !== source || m.id !== id || !['daily', 'manual'].includes(m.reason) || typeof m.created_at !== 'string' || !Number.isFinite(Date.parse(m.created_at)) || new Date(m.created_at).toISOString() !== m.created_at || m.day !== day(new Date(m.created_at)) || !m.files || typeof m.files !== 'object' || Array.isArray(m.files)) fail('保存の識別情報を確認できません。');
    const names = Object.keys(m.files);
    if (required.some(name => !names.includes(name)) || names.some(name => ![...required, optional].includes(name) || !hashPattern.test(m.files[name])) || readdirSync(path).some(name => name !== 'manifest.json' && !names.includes(name))) fail('保存範囲を確認できません。');
    return m;
  }
  function entry(id: string): AutomaticBackupItem {
    const m = manifest(id), paths = ['manifest.json', ...Object.keys(m.files)].map(name => join(root, id, name));
    const stamps = paths.map(path => { const stat = file(path, path.endsWith('.db') ? 256 * 1024 * 1024 : 262144); return [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, stat.mode]; });
    const version = hash(JSON.stringify([m, stamps]));
    let check: RestoreCheck | null = null;
    const report = join(root, `.check-${id}.json`);
    try {
      const saved = json(report), counts = saved.counts as Record<string, unknown> | undefined;
      if (saved.id === id && saved.version === version && saved.records_match === true && saved.settings_match === true
        && typeof saved.checked_at === 'string' && Number.isFinite(Date.parse(saved.checked_at)) && Number.isSafeInteger(saved.tables) && Number(saved.tables) >= 4
        && counts && ['events', 'participants', 'receipts', 'drafts', 'accounts'].every(key => Number.isSafeInteger(counts[key]) && Number(counts[key]) >= 0)
        && (saved.paid_total === null || typeof saved.paid_total === 'string' && /^\d{1,40}$/.test(saved.paid_total))) check = saved as unknown as RestoreCheck;
    } catch { /* Old, incomplete or absent reports are never successes. */ }
    return { id, version, created_at: m.created_at, bytes: lstatSync(join(root, id, 'seminars.db')).size, reason: m.reason, check };
  }
  function entries() {
    if (!owned()) return { items: [] as AutomaticBackupItem[], attention: false };
    const names = readdirSync(root); if (names.length > 4000) fail('自動保存先の項目数が多いため、確認を停止しました。');
    const items: AutomaticBackupItem[] = []; let attention = false;
    for (const id of names.filter(name => idPattern.test(name))) { try { items.push(entry(id)); } catch { attention = true; } }
    items.sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
    return { items, attention };
  }
  function status(): AutomaticBackupStatus {
    const result: AutomaticBackupStatus = { supported: false, reason: '', path: null, checked_at: clock().toISOString(), storage: options.storage ?? 'local', worker: 'stopped', retention_days: 30, items: [], limited: false, last_failure: null, attention: false };
    if (!options.enabled) { result.reason = 'この環境の自動保存は未起動です。Macでは scripts/review-mac.sh で起動してください。'; return result; }
    supported(); const found = entries(); result.supported = true; result.path = root;
    result.items = found.items.slice(0, 50); result.limited = found.items.length > 50; result.attention = found.attention;
    if (owned()) {
      try { const heartbeat = json(join(root, 'worker.json')); const age = clock().getTime() - Date.parse(String(heartbeat.at)); if (typeof heartbeat.pid === 'number' && heartbeat.pid > 0 && Number.isSafeInteger(heartbeat.pid) && age >= 0 && age < 180000 && alive(heartbeat.pid)) result.worker = 'running'; } catch { /* Stopped/unreadable is not running. */ }
      try { const failed = json(join(root, 'last-failure.json')); if (typeof failed.at === 'string' && Number.isFinite(Date.parse(failed.at))) result.last_failure = failed.at; } catch { /* No recorded attempt. */ }
    }
    return result;
  }
  async function rehearsal(path: string, expected: Manifest, consume?: (directory: string) => Promise<void>): Promise<Omit<RestoreCheck, 'id' | 'version'>> {
    let temporary: string | undefined, db: Database.Database | undefined;
    try {
      // macOS exposes its OS temp directory through /var -> /private/var.
      // Canonicalize only that OS-provided base before creating our private
      // directory. Selected source/backup paths still pass the strict noLinks guard.
      temporary = mkdtempSync(join(realpathSync(tmpdir()), 'smile-restore-check-')); chmodSync(temporary, 0o700);
      for (const [name, checksum] of Object.entries(expected.files)) {
        const original = join(path, name); file(original, name.endsWith('.db') ? 256 * 1024 * 1024 : 16384);
        if (hash(readFileSync(original)) !== checksum) fail('保存ファイルが作成時から変わっています。復元確認を中止しました。');
        const restored = join(temporary, name); copyFileSync(original, restored); chmodSync(restored, 0o600);
        if (hash(readFileSync(restored)) !== checksum) fail('一時フォルダへの復元で内容が一致しません。');
      }
      const key = settings(temporary);
      db = new Database(join(temporary, 'seminars.db'), { readonly: true, fileMustExist: true }); checkDb(db);
      const actual = digest(db);
      if (JSON.stringify(actual) !== JSON.stringify(expected.digest)) fail('復元した全テーブル・DB定義が保存時点と一致しません。');
      checkMfa(db, key);
      const count = (name: string) => actual.rows[name]?.count ?? 0;
      const result = { checked_at: clock().toISOString(), tables: Object.keys(actual.rows).length, counts: { events: count('seminars'), participants: count('participants'), receipts: count('participant_receipts'), drafts: count('event_mail_drafts'), accounts: count('auth_users') }, paid_total: sumPaid(db), records_match: true as const, settings_match: true as const };
      db.close(); db = undefined;
      if (consume) { atomicJson(join(temporary, 'manifest.json'), expected); await consume(temporary); }
      return result;
    } finally { try { db?.close(); } finally { if (temporary) rmSync(temporary, { recursive: true, force: true }); } }
  }
  async function verify(input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('確認するバックアップを選択してください。', 400);
    const body = input as Record<string, unknown>;
    if (Object.keys(body).some(key => !['id', 'version'].includes(key)) || typeof body.id !== 'string' || !idPattern.test(body.id) || typeof body.version !== 'string' || !hashPattern.test(body.version)) fail('確認するバックアップの指定が不正です。', 400);
    return locked(async () => {
      const id = body.id as string, before = entry(id);
      if (before.version !== body.version) fail('保存内容が変わっています。一覧を更新してください。');
      // Invalidate the previous success before rechecking; a failed check cannot leave a green badge.
      const report = join(root, `.check-${id}.json`); noLinks(report); rmSync(report, { force: true });
      const result = await rehearsal(join(root, id), manifest(id));
      if (entry(id).version !== before.version) fail('確認中に保存内容が変わりました。再取得してください。');
      const check: RestoreCheck = { id, version: before.version, ...result }; atomicJson(report, check); return check;
    });
  }
  function prune(now: Date) {
    // Only complete snapshots owned by this instance, older than 30 * 24 hours,
    // and only AFTER a newly created snapshot has passed a full restore rehearsal.
    const cutoff = now.getTime() - 30 * 86400000;
    for (const item of entries().items) {
      if (Date.parse(item.created_at) >= cutoff) continue;
      try {
        const m = manifest(item.id), path = join(root, item.id);
        for (const [name, checksum] of Object.entries(m.files)) { const p = join(path, name); file(p, name.endsWith('.db') ? 256 * 1024 * 1024 : 16384); if (hash(readFileSync(p)) !== checksum) fail(); }
        if (entry(item.id).version !== item.version) continue;
        rmSync(path, { recursive: true });
        const report = join(root, `.check-${item.id}.json`); noLinks(report); if (existsSync(report)) { file(report); rmSync(report); }
      } catch { /* Leave unknown, changed, linked or incomplete copies untouched. */ }
    }
  }
  async function save(reason: 'daily' | 'manual') {
    return locked(async () => {
      const now = clock();
      if (reason === 'daily') {
        const today = entries().items.find(item => day(new Date(item.created_at)) === day(now) && item.check);
        if (today) return today;
      }
      const id = `daily-${day(now).replaceAll('-', '')}-${randomBytes(8).toString('hex')}`;
      const pending = mkdtempSync(join(root, '.pending-')); chmodSync(pending, 0o700);
      let db: Database.Database | undefined, copy: Database.Database | undefined;
      try {
        const config = [...required.slice(1), ...(existsSync(join(active, optional)) ? [optional] : [])];
        const before = Object.fromEntries(config.map(name => { const path = join(active, name); file(path); return [name, hash(readFileSync(path))]; }));
        for (const name of config) { copyFileSync(join(active, name), join(pending, name)); chmodSync(join(pending, name), 0o600); }
        db = new Database(join(active, 'seminars.db'), { readonly: true, fileMustExist: true, timeout: 5000 });
        // SQLite's online backup API includes committed WAL transactions, even while the app is in use.
        await db.backup(join(pending, 'seminars.db')); db.close(); db = undefined; chmodSync(join(pending, 'seminars.db'), 0o600);
        for (const name of config) if (hash(readFileSync(join(active, name))) !== before[name] || hash(readFileSync(join(pending, name))) !== before[name]) fail('保存中にログイン設定が変わりました。次の試行で保存し直します。');
        copy = new Database(join(pending, 'seminars.db'), { fileMustExist: true }); copy.pragma('journal_mode=DELETE'); checkDb(copy);
        const expected = digest(copy); copy.close(); copy = undefined;
        const names = ['seminars.db', ...config], files = Object.fromEntries(names.map(name => [name, hash(readFileSync(join(pending, name)))]));
        const m: Manifest = { kind, source, id, created_at: now.toISOString(), day: day(now), reason, files, digest: expected };
        const checked = await rehearsal(pending, m);
        atomicJson(join(pending, 'manifest.json'), m);
        for (const name of [...names, 'manifest.json']) { const fd = openSync(join(pending, name), 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } }
        renameSync(pending, join(root, id));
        const saved = entry(id), result: RestoreCheck = { id, version: saved.version, ...checked };
        atomicJson(join(root, `.check-${id}.json`), result);
        prune(now);
        const failure = join(root, 'last-failure.json'); noLinks(failure); rmSync(failure, { force: true });
        return { ...saved, check: result };
      } finally { try { db?.close(); } finally { try { copy?.close(); } finally { rmSync(pending, { recursive: true, force: true }); } } }
    });
  }
  function heartbeat() { supported(); owned(true); atomicJson(join(root, 'worker.json'), { pid: process.pid, at: clock().toISOString() }); }
  function stop() {
    if (!owned()) return;
    const path = join(root, 'worker.json');
    try { if (json(path).pid === process.pid) rmSync(path); } catch { /* Never remove another process's heartbeat. */ }
  }
  async function withVerifiedSnapshot<T>(item: { id: string; version: string }, consume: (directory: string) => Promise<T>): Promise<T> {
    return locked(async () => {
      if (!item || typeof item.id !== 'string' || !idPattern.test(item.id) || typeof item.version !== 'string' || !hashPattern.test(item.version)) fail('保存するコピーの指定が不正です。', 400);
      const current = entry(item.id); if (current.version !== item.version) fail('保存内容が変わっています。一覧を更新してください。');
      let value: T | undefined;
      await rehearsal(join(root, item.id), manifest(item.id), async directory => { value = await consume(directory); });
      if (entry(item.id).version !== current.version) fail('確認中に保存内容が変わりました。再取得してください。');
      return value as T;
    });
  }
  return { status, save, verify, heartbeat, stop, withVerifiedSnapshot };
}
