import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, parse, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';

export class ServerPreflightError extends Error {
  constructor(message: string) { super(message); this.name = 'ServerPreflightError'; }
}
export type ServerPreflightResult = {
  checked_at: string; tables: number; records_match: true; source_unchanged: true;
  counts: { events: number | null; participants: number | null; receipts: number | null; receipt_revisions: number | null; accounts: number | null };
  paid_total: string | null;
};
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const names = ['seminars.db', 'seminars.db-wal', 'seminars.db-shm', 'seminars.db-journal', 'runtime.json', 'verification.json'];
function noLinks(path: string) {
  const absolute = resolve(path), root = parse(absolute).root; let current = root;
  for (const part of absolute.slice(root.length).split('/')) {
    if (!part) continue;
    current = join(current, part);
    try { if (lstatSync(current).isSymbolicLink()) throw new ServerPreflightError('リンクを含む保存先は確認できません。元の保存先を指定してください。'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  }
}
function sourceFiles(directory: string) {
  noLinks(directory);
  if (!lstatSync(directory).isDirectory()) throw new ServerPreflightError('確認用データの保存先が見つかりません。');
  return Object.fromEntries(names.map(name => {
    const file = join(directory, name); noLinks(file);
    try {
      const stat = lstatSync(file);
      if (!stat.isFile()) throw new ServerPreflightError('確認対象に通常のファイル以外が含まれています。');
      const limit = name.endsWith('.json') ? 16384 : name.endsWith('-shm') ? 16 * 1024 * 1024 : 256 * 1024 * 1024;
      if (stat.size > limit) throw new ServerPreflightError('この確認ツールで扱えるファイル容量を超えています。');
      return [name, { bytes: stat.size, stamp: [stat.ino, stat.mtimeMs, stat.ctimeMs, stat.mode], hash: hash(readFileSync(file)) }];
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [name, null]; throw error; }
  }));
}
function json(path: string): Record<string, unknown> {
  const result: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new ServerPreflightError('確認用の設定形式を確認できません。');
  return result as Record<string, unknown>;
}
function schema(db: Database.Database) {
  return db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' OR name='sqlite_sequence' ORDER BY type,name").all();
}
function digest(db: Database.Database) {
  const tableNames = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name NOT LIKE 'sqlite_%' OR name='sqlite_sequence') ORDER BY name").all() as { name: string }[]).map(row => row.name);
  const rows = Object.fromEntries(tableNames.map(name => {
    const statement = db.prepare(`SELECT * FROM ${quote(name)}`); statement.safeIntegers(true);
    const checks: string[] = [];
    for (const row of statement.iterate()) checks.push(hash(JSON.stringify(row, (_key, value) => typeof value === 'bigint' ? { sqlite_integer: value.toString() } : value)));
    checks.sort(); return [name, { count: checks.length, hash: hash(JSON.stringify(checks)) }];
  }));
  return { schema: hash(JSON.stringify(schema(db))), rows };
}
function check(db: Database.Database) {
  db.pragma('trusted_schema=OFF'); db.pragma('query_only=ON');
  if (db.pragma('integrity_check(1)', { simple: true }) !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) throw new ServerPreflightError('データの整合性を確認できません。元データを変更せず停止しました。');
}

/** Local rehearsal only. No app initializers, network, export or production DB writes. */
export async function runServerPreflight(source: string): Promise<ServerPreflightResult> {
  const directory = resolve(source); let temporary: string | undefined, beforeDb: Database.Database | undefined, afterDb: Database.Database | undefined;
  try {
    const original = sourceFiles(directory);
    if (!original['seminars.db']?.bytes || !original['runtime.json'] || !original['verification.json']) throw new ServerPreflightError('確認用のDB・ログイン設定・識別設定が不足しています。');
    if (original['seminars.db-journal']) throw new ServerPreflightError('処理途中の補助ファイルがあります。システムを停止してから確認してください。');
    const marker = json(join(directory, 'verification.json')), runtime = json(join(directory, 'runtime.json'));
    if (marker.kind !== 'smile-verification') throw new ServerPreflightError('確認用として識別できるデータだけを対象にします。');
    if (typeof runtime.mfa_key !== 'string' || !/^[a-f0-9]{64}$/.test(runtime.mfa_key)) throw new ServerPreflightError('ログイン用暗号化キーの形式を確認できません。値は送らず、設定を保持してください。');
    temporary = mkdtempSync(join(tmpdir(), 'smile-server-rehearsal-')); chmodSync(temporary, 0o700);
    const copied = join(temporary, 'source'), restored = join(temporary, 'restored'); mkdirSync(copied, { mode: 0o700 }); mkdirSync(restored, { mode: 0o700 });
    for (const name of ['seminars.db', 'seminars.db-wal', 'runtime.json', 'verification.json']) {
      if (!original[name]) continue;
      const path = join(copied, name); copyFileSync(join(directory, name), path); chmodSync(path, 0o600);
      if (hash(readFileSync(path)) !== original[name].hash) throw new ServerPreflightError('コピー中に元のデータが変わりました。システムを停止して再確認してください。');
    }
    // SHM is an index cache, rebuilt from the copied WAL. Never open the original DB.
    beforeDb = new Database(join(copied, 'seminars.db'), { fileMustExist: true }); check(beforeDb);
    const expected = digest(beforeDb);
    for (const required of ['seminars', 'participants', 'participant_receipts', 'auth_users']) if (!Object.hasOwn(expected.rows, required)) throw new ServerPreflightError('移行前の確認に必要なデータ項目がありません。現在の配布版を確認してください。');
    const destination = join(restored, 'seminars.db'); await beforeDb.backup(destination); chmodSync(destination, 0o600);
    for (const name of ['runtime.json', 'verification.json']) { copyFileSync(join(copied, name), join(restored, name)); chmodSync(join(restored, name), 0o600); }
    afterDb = new Database(destination, { readonly: true, fileMustExist: true }); check(afterDb);
    const actual = digest(afterDb);
    if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new ServerPreflightError('コピー前後のデータが一致しません。元データを変更せず停止しました。');
    for (const name of ['runtime.json', 'verification.json']) if (hash(readFileSync(join(restored, name))) !== original[name]!.hash) throw new ServerPreflightError('コピー前後のログイン設定が一致しません。');
    let total: string | null = null;
    const columns = afterDb.prepare('PRAGMA table_info(participants)').all() as { name: string }[];
    if (['paid_amount', 'payment_status'].every(key => columns.some(column => column.name === key))) {
      let sum = BigInt(0); const statement = afterDb.prepare("SELECT paid_amount FROM participants WHERE payment_status='paid' AND paid_amount IS NOT NULL"); statement.safeIntegers(true);
      for (const row of statement.iterate() as Iterable<{ paid_amount: bigint }>) { if (typeof row.paid_amount !== 'bigint' || row.paid_amount < BigInt(0)) throw new ServerPreflightError('入金額の形式を確認できません。'); sum += row.paid_amount; }
      total = sum.toString();
    }
    if (JSON.stringify(sourceFiles(directory)) !== JSON.stringify(original)) throw new ServerPreflightError('確認中に元のデータが変わりました。システムを停止して再確認してください。');
    const count = (name: string) => actual.rows[name]?.count ?? null;
    return { checked_at: new Date().toISOString(), tables: Object.keys(actual.rows).length, records_match: true, source_unchanged: true,
      counts: { events: count('seminars'), participants: count('participants'), receipts: count('participant_receipts'), receipt_revisions: count('participant_receipt_name_revisions'), accounts: count('auth_users') }, paid_total: total };
  } catch (error) {
    if (error instanceof ServerPreflightError) throw error;
    throw new ServerPreflightError('移行前の確認を完了できませんでした。データと設定の形式・権限を確認してください。元データは変更していません。');
  } finally {
    try { try { afterDb?.close(); } finally { beforeDb?.close(); } }
    finally { if (temporary) rmSync(temporary, { recursive: true, force: true }); }
  }
}
