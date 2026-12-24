import { resolve } from 'node:path';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';
import { createDropboxBackup } from '../lib/dropbox-backup.ts';

if (process.env.SMILE_AUTOMATIC_BACKUP !== '1' || process.env.SMILE_VERIFICATION_MODE !== '1' || process.env.SMILE_VERIFICATION_EPHEMERAL === '1' || !process.env.SMILE_DATA_DIR) {
  console.error('自動保存は、保存済みのMac確認用システムから起動してください。'); process.exitCode = 1;
} else {
  const manager = createAutomaticBackup(resolve(process.env.SMILE_DATA_DIR), { enabled: true, backupRoot: process.env.SMILE_REVIEW_BACKUP_ROOT, projectRoot: process.env.SMILE_BACKUP_PROJECT_DIR });
  const transfer = new AbortController();
  const dropbox = createDropboxBackup(resolve(process.env.SMILE_DATA_DIR), { manager, backupRoot: process.env.SMILE_REVIEW_BACKUP_ROOT,
    fetcher: (input, options) => fetch(input, { ...options, signal: options?.signal ? AbortSignal.any([transfer.signal, options.signal]) : transfer.signal }),
  });
  let stopped = false, busy = false, timer, attempt = 0, failed = false;
  let dropboxFailed = false;
  function finish() { try { manager.stop(); } catch { /* No source data is changed when stopping. */ } }
  function stop() { stopped = true; transfer.abort(); clearTimeout(timer); if (!busy) finish(); }
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  async function tick() {
    busy = true;
    try {
      manager.heartbeat();
      if (attempt++ % 5 === 0) {
        const saved = await manager.save('daily');
        if (attempt === 1 || failed) console.log(`自動バックアップ確認済み：${saved.created_at}（保存と一時復元の照合完了）`);
        failed = false;
        try { await dropbox.sync(); dropboxFailed = false; }
        catch { if (!dropboxFailed) console.error('Dropboxへの保存に要確認の項目があります。ローカル保存は完了しています。バックアップの確認画面で状況を確認してください。'); dropboxFailed = true; }
      }
    } catch {
      if (!failed) console.error('自動バックアップに要確認の項目があります。「バックアップの確認」で保存結果と保存先を確認してください。次の試行で再確認します。');
      failed = true;
    } finally {
      busy = false;
      if (stopped) finish(); else timer = setTimeout(tick, 60000);
    }
  }
  await tick();
}
