import { lstatSync, chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { persistentReviewSettings, verifyPersistentReviewMount, PersistentReviewError } from './persistent-review.ts';
import { importPersistentReview } from './persistent-review-import.ts';
import { downloadDropboxSnapshot, dropboxConnectionPath, storeDropboxConnection, connectDropbox } from './dropbox-backup.ts';
import { recoveryKey } from './backup-archive.ts';

export type MigrationSource = { kind: 'smile-server-migration-v1'; client_id: string; folder: string; file_name: string; manifest_hash: string };
export function parseMigrationSource(input: unknown): MigrationSource {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PersistentReviewError('Mac補助ツールでコピーした確認情報を貼り付けてください。');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).sort().join(',') !== 'client_id,file_name,folder,kind,manifest_hash' || value.kind !== 'smile-server-migration-v1'
    || typeof value.client_id !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(value.client_id)
    || typeof value.folder !== 'string' || !value.folder.startsWith('/') || value.folder.endsWith('/') || value.folder.length > 1000 || /[\u0000-\u001f\u007f]/.test(value.folder) || value.folder.split('/').some(part => part === '.' || part === '..') || value.folder.includes('//')
    || typeof value.file_name !== 'string' || !/^smile-[a-f0-9]{12}-daily-\d{8}-[a-f0-9]{16}\.smilebackup$/.test(value.file_name)
    || typeof value.manifest_hash !== 'string' || !/^[a-f0-9]{64}$/.test(value.manifest_hash)) throw new PersistentReviewError('移行元の確認情報が不正です。Mac補助ツールの結果を使ってください。');
  return value as MigrationSource;
}
type Settings = ReturnType<typeof persistentReviewSettings>;
export function requireEmptyMigrationTarget(settings: Settings, mountInfo?: string) {
  verifyPersistentReviewMount(settings, mountInfo);
  const connection = dropboxConnectionPath(settings.directory, settings.backupRoot);
  const present = (path: string) => { try { lstatSync(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw new PersistentReviewError('既存の保存先を確認できません。変更せず停止しました。'); } };
  if ([settings.directory, join(settings.mountPath, '.smile-initial-import-lock'), connection, connection + '.state', connection + '.lock'].some(present)) throw new PersistentReviewError('配置済みのデータ・接続設定・未完了の作業があります。上書きせず停止しました。');
}
/** Provider-authenticated HTTPS download, then the existing verified initial-placement path. */
export async function importDropboxMigration(settings: Settings, source: MigrationSource, connection: Awaited<ReturnType<typeof connectDropbox>>, password: string, fetcher: typeof fetch = fetch, mountInfo?: string) {
  source = parseMigrationSource(source); requireEmptyMigrationTarget(settings, mountInfo);
  if (connection.client_id !== source.client_id || connection.folder !== source.folder) throw new PersistentReviewError('接続したDropboxアプリ・共有先が、Macの確認情報と一致しません。');
  const temporary = mkdtempSync(join(settings.mountPath, '.smile-dropbox-import-')); chmodSync(temporary, 0o700);
  let placed = false;
  try {
    const archive = join(temporary, 'selected.smilebackup');
    await downloadDropboxSnapshot(connection, source.file_name, archive, fetcher);
    const check = await importPersistentReview(settings, archive, password, mountInfo, source.manifest_hash); placed = true;
    storeDropboxConnection(settings.directory, { ...connection, ...recoveryKey(password) }, settings.backupRoot);
    return check;
  } catch {
    throw new PersistentReviewError(placed
      ? 'データの配置は完了していますが、Dropbox接続設定の保存を確認できませんでした。再配置せず、現在の状態を確認してください。'
      : 'Dropboxコピーの取得・照合・初回配置を完了できませんでした。確認情報・認可・パスワードを確認してください。既存の保存先は上書きしません。');
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
