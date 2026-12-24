export type RestoreCheck = {
  id: string; version: string; checked_at: string; tables: number;
  counts: { events: number; participants: number; receipts: number; drafts: number; accounts: number };
  paid_total: string | null; records_match: true; settings_match: true;
};
export type AutomaticBackupItem = {
  id: string; version: string; created_at: string; bytes: number;
  reason: 'daily' | 'manual'; check: RestoreCheck | null;
};
export type AutomaticBackupStatus = {
  supported: boolean; reason: string; path: string | null; checked_at: string; storage: 'local' | 'server';
  worker: 'running' | 'stopped'; retention_days: 30; items: AutomaticBackupItem[]; limited: boolean;
  last_failure: string | null; attention: boolean;
};
