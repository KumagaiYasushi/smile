// Standalone Mac helper: create a NEW copy from the accessible live source.
// Existing archives and their encryption settings are never used to recover data.
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readFileSync, realpathSync, mkdtempSync, chmodSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

async function hidden(label) {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) throw new Error();
  process.stdout.write(label); process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '', ended = false, overflow = false;
    const finish = error => { if (ended) return; ended = true; process.stdin.off('data', receive); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); if (error) reject(error); else resolve(value); };
    function receive(chunk) { for (const c of chunk) { if (c === '\u0003') return finish(new Error()); if (c === '\r' || c === '\n') return finish(overflow ? new Error() : undefined); if (overflow) continue; if (c === '\u007f' || c === '\b') value = [...value].slice(0, -1).join(''); else if (c >= ' ') value += c; if (value.length > 128) { value = ''; overflow = true; } } }
    process.stdin.on('data', receive);
  });
}
let temporary;
const cleanup = () => { if (temporary) { rmSync(temporary, { recursive: true, force: true }); temporary = undefined; } };
process.once('SIGINT', () => { cleanup(); process.exit(130); });
process.once('SIGTERM', () => { cleanup(); process.exit(143); });
try {
  if (process.argv.length > 3) throw new Error();
  const project = resolve(process.argv[2] ?? join(homedir(), 'SmileLocal/smile-mac-review-20261209'));
  const identity = JSON.parse(readFileSync(join(project, 'review-install.json'), 'utf8'));
  if (identity.kind !== 'smile-review-restart' || identity.version !== 1) throw new Error();
  const listener = spawnSync('lsof', ['-nP', '-iTCP:3300', '-sTCP:LISTEN'], { stdio: 'ignore' });
  if (listener.status === 0) { console.error('smileを起動しているターミナルで control + C を押して停止してから実行してください。'); process.exit(1); }
  if (listener.error || listener.signal || listener.status !== 1) throw new Error();
  const { createAutomaticBackup } = await import(pathToFileURL(join(project, 'lib/automatic-backup.ts')));
  const { createDropboxBackup, dropboxConnectionPath, storeDropboxConnection } = await import(pathToFileURL(join(project, 'lib/dropbox-backup.ts')));
  const { recoveryKey } = await import(pathToFileURL(join(project, 'lib/backup-archive.ts')));
  const directory = join(project, 'data/verification'), backupRoot = process.env.SMILE_REVIEW_BACKUP_ROOT;
  const originalManager = createAutomaticBackup(directory, { enabled: true, backupRoot });
  if (!createDropboxBackup(directory, { manager: originalManager, backupRoot }).status().configured) throw new Error();
  // Only the already-authorized provider connection is reused. Old key/salt are not selected.
  const { client_id, refresh_token, namespace, folder_id, folder, shared_folder_id } = JSON.parse(readFileSync(dropboxConnectionPath(directory, backupRoot), 'utf8'));
  console.log('現在のMacの元データから、新しい移行用コピーを作成します。');
  console.log('保存先：' + folder);
  console.log('新しい専用パスワードを12〜128文字で決め、パスワード管理アプリ等に保管してください。');
  const password = await hidden('新しい移行用パスワード（非表示）：');
  if (password.length < 12) throw new Error();
  const repeated = await hidden('同じ新しいパスワードをもう一度（非表示）：');
  if (password !== repeated) { console.error('2回の入力が一致しません。コピーは作成していません。もう一度この補助ツールを実行してください。'); process.exitCode = 1; }
  else {
    temporary = mkdtempSync(join(realpathSync(tmpdir()), 'smile-new-migration-')); chmodSync(temporary, 0o700);
    const manager = createAutomaticBackup(directory, { enabled: true, backupRoot: temporary });
    storeDropboxConnection(directory, { client_id, refresh_token, namespace, folder_id, folder, shared_folder_id, ...recoveryKey(password) }, temporary);
    console.log('新しいパスワードで保存し、Dropboxからの取得・一時復元照合を行います。');
    const result = await createDropboxBackup(directory, { manager, backupRoot: temporary }).sync(true), latest = result?.latest;
    if (!latest?.check?.records_match || !latest.check.settings_match) throw new Error();
    const source = { kind: 'smile-server-migration-v1', client_id, folder: result.folder, file_name: latest.file_name, manifest_hash: latest.check.version };
    const text = JSON.stringify(source).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    console.log('新しい移行用コピーの保存・取得・復元照合が完了しました。');
    console.log(`イベント${latest.check.counts.events}件／参加者${latest.check.counts.participants}件／領収書${latest.check.counts.receipts}件／下書き${latest.check.counts.drafts}件`);
    if (latest.check.paid_total !== null) console.log('入金合計：¥' + BigInt(latest.check.paid_total).toLocaleString('ja-JP'));
    console.log('SMILE_MIGRATION_INFO=' + text);
    if (process.platform === 'darwin') {
      const copy = spawnSync('pbcopy', [], { input: text });
      console.log(copy.status === 0 ? '移行の確認情報をコピーしました。' : 'SMILE_MIGRATION_INFO= の後ろのJSONをコピーしてください。');
    }
    console.log('この新しいパスワードを、Renderのバックアップ用パスワード入力欄で使ってください。');
    console.log('Macの元データ・既存バックアップ・従来のDropbox自動保存設定は保持しています。');
    console.log('過去の暗号化ファイルのパスワードは変更していません。新しいパスワードをチャットやDropboxへ保存しないでください。');
  }
} catch {
  console.error('新しい移行用コピーを確認できませんでした。12〜128文字のパスワード・Macの停止状態・Dropbox接続を確認してください。秘密値や設定ファイルは表示しないでください。'); process.exitCode = 1;
} finally { cleanup(); }
