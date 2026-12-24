import type { RestoreCheck } from './automatic-backup';
export type DropboxBackupStatus = {
  configured: boolean; folder: string | null; checked_at: string;
  latest: { saved_at: string; snapshot_at: string; file_name: string; check: RestoreCheck } | null;
  failed_at: string | null; cleanup_pending: boolean;
};
