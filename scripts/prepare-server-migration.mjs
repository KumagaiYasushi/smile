// Standalone helper for the already-installed Mac review; only public metadata goes to clipboard.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

try {
  if (process.argv.length > 3) throw new Error();
  const project = resolve(process.argv[2] ?? join(homedir(), 'SmileLocal/smile-mac-review-20261209'));
  const identity = JSON.parse(readFileSync(join(project, 'review-install.json'), 'utf8'));
  if (identity.kind !== 'smile-review-restart' || identity.version !== 1) throw new Error();
  const listener = spawnSync('lsof', ['-nP', '-iTCP:3300', '-sTCP:LISTEN'], { stdio: 'ignore' });
  if (listener.status === 0) { console.error('smileを起動しているターミナルで control + C を押して停止してから実行してください。'); process.exit(1); }
  if (listener.error || listener.signal || listener.status !== 1) throw new Error();
  const { createAutomaticBackup } = await import(pathToFileURL(join(project, 'lib/automatic-backup.ts')));
  const { createDropboxBackup, dropboxConnectionPath } = await import(pathToFileURL(join(project, 'lib/dropbox-backup.ts')));
  const directory = join(project, 'data/verification'), backupRoot = process.env.SMILE_REVIEW_BACKUP_ROOT;
  const manager = createAutomaticBackup(directory, { enabled: true, backupRoot });
  const service = createDropboxBackup(directory, { manager, backupRoot });
  if (!service.status().configured) throw new Error();
  console.log('現在のMacを保存し、Dropboxからの取得・復元照合を行います。');
  const result = await service.sync(true), latest = result?.latest;
  if (!latest?.check?.records_match || !latest.check.settings_match) throw new Error();
  const client = JSON.parse(readFileSync(dropboxConnectionPath(directory, backupRoot), 'utf8')).client_id;
  if (typeof client !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(client) || !result.folder) throw new Error();
  const source = { kind: 'smile-server-migration-v1', client_id: client, folder: result.folder,
    file_name: latest.file_name, manifest_hash: latest.check.version };
  const text = JSON.stringify(source).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  console.log('最終コピーの保存・取得・復元照合が完了しました。');
  console.log(`イベント${latest.check.counts.events}件／参加者${latest.check.counts.participants}件／領収書${latest.check.counts.receipts}件／下書き${latest.check.counts.drafts}件`);
  if (latest.check.paid_total !== null) console.log('入金合計：¥' + BigInt(latest.check.paid_total).toLocaleString('ja-JP'));
  console.log('SMILE_MIGRATION_INFO=' + text);
  if (process.platform === 'darwin') {
    const copy = spawnSync('pbcopy', [], { input: text });
    console.log(copy.status === 0 ? '移行の確認情報をコピーしました。RenderのShellの入力欄に、そのまま貼り付けられます。' : '自動コピーできませんでした。SMILE_MIGRATION_INFO= の後ろのJSONをコピーしてください。');
  }
  console.log('確認情報にパスワード・トークン・暗号化キーは含めていません。Macのデータと接続設定は保持しています。');
} catch {
  console.error('移行用コピーを確認できませんでした。Mac本体の場所・停止状態・Dropboxの接続を確認してください。秘密の設定ファイルは表示しないでください。'); process.exitCode = 1;
}
