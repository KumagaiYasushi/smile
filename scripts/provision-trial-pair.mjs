// Trusted server-console helper only. No web endpoint and no account bootstrap.
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { persistentReviewSettings, verifyPersistentReviewStore } from '../lib/persistent-review.ts';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';
import { createDropboxBackup } from '../lib/dropbox-backup.ts';

export class TrialProvisionError extends Error {
  constructor(message) { super(message); this.name = 'TrialProvisionError'; }
}
export async function provisionTrialPair(issued, options = {}) {
  if (!issued || Object.keys(issued).sort().join(',') !== 'kind,users' || issued.kind !== 'smile-trial-pair-v1' || !Array.isArray(issued.users) || issued.users.length !== 2) throw new TrialProvisionError('2名分の発行情報を確認してください。');
  const users = issued.users;
  for (const user of users) {
    if (!user || Object.keys(user).sort().join(',') !== 'email,password_hash' || typeof user.email !== 'string' || user.email.length > 254 || user.email !== user.email.trim().toLowerCase() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email) || typeof user.password_hash !== 'string' || !/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(user.password_hash)) throw new TrialProvisionError('発行情報の形式を確認してください。');
  }
  if (users[0].email === users[1].email || users[0].password_hash === users[1].password_hash) throw new TrialProvisionError('2名それぞれの発行情報が必要です。');
  const settings = persistentReviewSettings(options.env ?? process.env); verifyPersistentReviewStore(settings, options.mountInfo);
  const db = new Database(join(settings.directory, 'seminars.db'), { fileMustExist: true }); db.pragma('busy_timeout=5000'); db.pragma('foreign_keys=ON');
  function existing() {
    const rows = users.map(user => db.prepare('SELECT id,role,active,password_hash FROM auth_users WHERE email=?').get(user.email));
    if (rows.every(row => !row)) return null;
    if (rows.every((row, i) => row?.role === 'member' && row.active === 1 && row.password_hash === users[i].password_hash)) return rows.map(row => row.id);
    throw new TrialProvisionError('既存アカウントと発行情報が一致しません。上書きや再有効化をせず停止しました。');
  }
  try {
    existing();
    const manager = createAutomaticBackup(settings.directory, { enabled: true, backupRoot: settings.backupRoot, projectRoot: settings.runtime.SMILE_BACKUP_PROJECT_DIR, storage: 'server' });
    const backups = createDropboxBackup(settings.directory, { manager, backupRoot: settings.backupRoot, fetcher: options.fetcher ?? fetch });
    try {
      if (!backups.status().configured) throw new Error();
      const before = await backups.sync(true); if (!before?.latest?.check?.records_match || !before.latest.check.settings_match) throw new Error();
    } catch { throw new TrialProvisionError('登録前のバックアップを確認できませんでした。アカウントは変更していません。'); }
    const result = db.transaction(() => {
      const ids = existing(); if (ids) return { ids, created: false };
      const added = [];
      for (const user of users) {
        const id = Number(db.prepare("INSERT INTO auth_users(email,role,password_hash) VALUES(?,'member',?)").run(user.email, user.password_hash).lastInsertRowid);
        db.prepare('INSERT INTO auth_audit(actor_id,target_user_id,action,occurred_at) VALUES(NULL,?,?,?)').run(id, 'trial_user_created', Math.floor(Date.now() / 1000)); added.push(id);
      }
      return { ids: added, created: true };
    }).immediate();
    // A failed off-site copy after commit must never be reported as an account-creation failure.
    let saved;
    try {
      saved = await backups.sync(true); if (!saved?.latest?.check?.records_match || !saved.latest.check.settings_match) throw new Error();
    } catch { return { ...result, emails: users.map(user => user.email), backup_verified: false }; }
    return { ...result, emails: users.map(user => user.email), backup_verified: true, backup_file: saved.latest.file_name, check: saved.latest.check };
  } finally { db.close(); }
}
