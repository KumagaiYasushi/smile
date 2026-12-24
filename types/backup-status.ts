export type BackupFileState = 'present' | 'missing' | 'blocked';
export type BackupFiles = { database: BackupFileState; runtime: BackupFileState; marker: BackupFileState };
export type BackupItem = { id: string; path: string; saved_at: string; bytes: number | null; files: BackupFiles; version: string };
export type BackupList = { supported: boolean; reason: string; path: string | null; items: BackupItem[]; limited: boolean; checked_at: string };
export type BackupInspection = {
  id: string; version: string; checked_at: string;
  database: 'ok' | 'failed' | 'unavailable'; settings: 'ok' | 'incomplete';
  counts: { events: number | null; participants: number | null; receipts: number | null };
  notes: string[];
};
export const BACKUP_FILE_LABELS: Record<BackupFileState, string> = { present: 'あり', missing: 'なし', blocked: '確認不可' };
