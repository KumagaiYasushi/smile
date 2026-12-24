import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, mkdtempSync, copyFileSync, chmodSync, rmSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { TaskError } from '../types/task.ts';
import type { BackupFiles, BackupFileState, BackupInspection, BackupItem, BackupList } from '../types/backup-status.ts';

// Only updater-created copies beside this instance's marked verification directory.
// No filesystem path supplied by the browser is ever opened.
const validId = /^[a-z][a-z0-9-]*-[A-Za-z0-9_-]{6,80}$/;
function safePath(path: string) {
  const absolute = resolve(path), root = parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split('/')) {
    if (!part) continue;
    current = join(current, part);
    try { if (lstatSync(current).isSymbolicLink()) return false; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true; return false; }
  }
  return true;
}
function fileState(path: string): BackupFileState {
  if (!safePath(path)) return 'blocked';
  try { return lstatSync(path).isFile() ? 'present' : 'blocked'; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'blocked'; }
}
function jsonFile(path: string): Record<string, unknown> {
  if (fileState(path) !== 'present' || lstatSync(path).size > 16384) throw new Error('unreadable settings');
  const result: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('invalid settings');
  return result as Record<string, unknown>;
}
function signature(paths: string[]) {
  return createHash('sha256').update(JSON.stringify(paths.map(path => {
    try { const s = lstatSync(path); return [path, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.mode]; }
    catch { return [path, null]; }
  }))).digest('hex');
}
export function createBackupInspector(directory: string, verification: boolean) {
  const active = resolve(directory), root = join(dirname(active), '.review-backups');
  function supported() {
    if (!verification) return false;
    try { return safePath(active) && jsonFile(join(active, 'verification.json')).kind === 'smile-verification'; }
    catch { return false; }
  }
  function item(id: string): BackupItem | null {
    if (!validId.test(id)) return null;
    const path = join(root, id);
    if (!safePath(path)) return null;
    const stat = lstatSync(path); if (!stat.isDirectory()) return null;
    const paths = [path, ...['seminars.db', 'runtime.json', 'verification.json', 'seminars.db-wal', 'seminars.db-shm', 'seminars.db-journal'].map(name => join(path, name))];
    const files: BackupFiles = { database: fileState(paths[1]), runtime: fileState(paths[2]), marker: fileState(paths[3]) };
    const db = files.database === 'present' ? lstatSync(paths[1]) : null;
    return { id, path, saved_at: new Date(db?.mtimeMs ?? stat.mtimeMs).toISOString(), bytes: db?.size ?? null, files, version: signature(paths) };
  }
  function list(): BackupList {
    const result: BackupList = { supported: supported(), reason: '', path: null, items: [], limited: false, checked_at: new Date().toISOString() };
    if (!result.supported) { result.reason = 'この画面は、Mac更新前に保存された検証用データのコピーに対応しています。この環境では保存先を確認できません。'; return result; }
    result.path = root;
    if (!safePath(root)) throw new TaskError('保存先を確認できません。リンク先のフォルダは読み取りません。', 409);
    let names: string[];
    try { names = readdirSync(root); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result; throw new TaskError('保存先を読み取れません。フォルダの権限を確認してください。', 409); }
    if (names.length > 2000) throw new TaskError('保存先の項目数が多いため一覧を取得できません。保存先の整理は別途確認してください。', 409);
    for (const name of names) {
      try { const found = item(name); if (found) result.items.push(found); }
      catch { throw new TaskError('保存先の内容が変わったか、読み取れない項目があります。再取得してください。', 409); }
    }
    result.items.sort((a, b) => b.saved_at.localeCompare(a.saved_at) || a.id.localeCompare(b.id));
    result.limited = result.items.length > 50; result.items = result.items.slice(0, 50);
    return result;
  }
  function inspect(input: unknown): BackupInspection {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TaskError('確認するコピーを選択してください');
    const body = input as Record<string, unknown>;
    if (Object.keys(body).some(key => !['id', 'version'].includes(key)) || typeof body.id !== 'string' || !validId.test(body.id) || typeof body.version !== 'string' || !/^[a-f0-9]{64}$/.test(body.version)) throw new TaskError('確認するコピーの指定が不正です');
    const found = list().items.find(entry => entry.id === body.id);
    if (!found) throw new TaskError('選んだコピーを確認できません。一覧を更新してください。', 404);
    if (found.version !== body.version) throw new TaskError('コピーの内容が変わっています。一覧を更新してから確認してください。', 409);
    const result: BackupInspection = { id: found.id, version: found.version, checked_at: new Date().toISOString(), database: 'unavailable', settings: 'incomplete', counts: { events: null, participants: null, receipts: null }, notes: [] };
    let db: Database.Database | undefined, temporary: string | undefined;
    try {
      const wal = join(found.path, 'seminars.db-wal'), shm = join(found.path, 'seminars.db-shm');
      const walState = fileState(wal), shmState = fileState(shm);
      let unavailable = '';
      if (found.files.database !== 'present') unavailable = 'データファイルがないか、安全に読み取れる通常のファイルではありません。';
      else if (!found.bytes) unavailable = 'データファイルの容量が0バイトのため確認できません。';
      else if (found.bytes > 256 * 1024 * 1024) unavailable = 'データファイルが256MBを超えるため、この画面では確認できません。';
      else if (fileState(join(found.path, 'seminars.db-journal')) !== 'missing') unavailable = '処理途中の可能性がある補助ファイルが残っています。この画面では確認できません。';
      else if (walState === 'blocked' || shmState === 'blocked') unavailable = '補助ファイルを安全に確認できません。リンク先は読み取りません。';
      else if (walState === 'present' && lstatSync(wal).size !== 0) unavailable = 'データが入った書き込み用の補助ファイルが残っています。データ本体だけでは確認できません。';
      else if (shmState === 'present' && (walState !== 'present' || lstatSync(shm).size > 1024 * 1024)) unavailable = '補助ファイルの組み合わせを確認できないため、この画面では確認できません。';
      // Updaters validate their SQLite backup in readonly mode. SQLite leaves a
      // zero-byte WAL and an SHM index after that read. With no WAL frames the
      // index contains no additional records; inspect only the private main-DB
      // copy. Nonempty WAL, journals and links above remain unconfirmed.
      if (unavailable) {
        result.notes.push(unavailable);
      } else {
        // SQLite can create -wal/-shm even on a readonly WAL database. Inspect a
        // private temporary copy, so the original backup remains byte-for-byte intact.
        temporary = mkdtempSync(join(tmpdir(), 'smile-backup-check-')); chmodSync(temporary, 0o700);
        const file = join(temporary, 'seminars.db'); copyFileSync(join(found.path, 'seminars.db'), file); chmodSync(file, 0o600);
        db = new Database(file, { readonly: true, fileMustExist: true, timeout: 1000 });
        db.pragma('trusted_schema = OFF'); db.pragma('query_only = ON');
        if (db.pragma('integrity_check(1)', { simple: true }) !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) throw new Error('database check failed');
        for (const [key, table] of [['events', 'seminars'], ['participants', 'participants'], ['receipts', 'participant_receipts']] as const) {
          if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) result.counts[key] = (db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count;
        }
        result.database = 'ok';
        if (Object.values(result.counts).some(n => n === null)) result.notes.push('過去の版に含まれない項目は「項目なし」と表示しています。');
      }
    } catch { result.database = 'failed'; result.counts = { events: null, participants: null, receipts: null }; result.notes.push('データの読み取り確認を完了できませんでした。'); }
    finally { try { db?.close(); } finally { if (temporary) rmSync(temporary, { recursive: true, force: true }); } }
    try {
      const runtime = jsonFile(join(found.path, 'runtime.json')), marker = jsonFile(join(found.path, 'verification.json'));
      if (marker.kind === 'smile-verification' && typeof runtime.mfa_key === 'string' && /^[a-f0-9]{64}$/.test(runtime.mfa_key)) result.settings = 'ok';
    } catch { /* Contents, credentials and parser errors must never leave the server. */ }
    if (result.settings !== 'ok') result.notes.push('ログインに必要な設定ファイルが不足しているか、形式を確認できません。');
    const current = item(found.id);
    if (!current || current.version !== found.version) throw new TaskError('確認中にコピーが変更されました。一覧を更新してから確認してください。', 409);
    return result;
  }
  return { list, inspect };
}
