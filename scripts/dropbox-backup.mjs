import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';
import { inspectEncryptedSnapshot, recoveryKey } from '../lib/backup-archive.ts';
import { connectDropbox, createDropboxBackup, dropboxAuthorization, dropboxConnectionPath, storeDropboxConnection } from '../lib/dropbox-backup.ts';
import { persistentReviewSettings, verifyPersistentReviewStore } from '../lib/persistent-review.ts';

const project = join(dirname(fileURLToPath(import.meta.url)), '..');
let directory = join(project, 'data/verification'), backupRoot = process.env.SMILE_REVIEW_BACKUP_ROOT, projectRoot = process.env.SMILE_BACKUP_PROJECT_DIR;
const [action, file] = process.argv.slice(2);
async function ask(label, hidden = false) {
  if (!process.stdin.isTTY) throw new Error('接続設定・復元確認は、ご自身のターミナルで実行してください。秘密の値をチャットへ貼らないでください。');
  if (!hidden) { const input = createInterface({ input: process.stdin, output: process.stdout }); try { return (await input.question(label)).trim(); } finally { input.close(); } }
  process.stdout.write(label); process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    function finish(error) { process.stdin.off('data', receive); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); if (error) reject(error); else resolve(value); }
    function receive(chunk) { for (const c of chunk) { if (c === '\u0003') return finish(new Error('中止しました。')); if (c === '\r' || c === '\n') return finish(); if (c === '\u007f' || c === '\b') value = [...value].slice(0, -1).join(''); else if (c >= ' ') value += c; if (value.length > 4096) return finish(new Error('入力が長すぎます。')); } }
    process.stdin.on('data', receive);
  });
}
function print(check) {
  console.log(`一時復元：照合済み（全${check.tables}テーブルとログイン設定）`);
  console.log(`イベント${check.counts.events}件／参加者${check.counts.participants}件／領収書${check.counts.receipts}件／下書き${check.counts.drafts}件`);
  if (check.paid_total !== null) console.log('入金合計：¥' + BigInt(check.paid_total).toLocaleString('ja-JP'));
  console.log('現在のデータは置き換えていません。一時コピーは削除しました。');
}
try {
  if (action === 'restore-check' && file && process.argv.length === 4) {
    const password = await ask('研究会で共有しているバックアップ用パスワード（非表示）：', true); print(await inspectEncryptedSnapshot(file, password));
  } else {
    if (!['setup', 'status', 'save'].includes(action) || file) throw new Error('使い方：node scripts/dropbox-backup.mjs setup / status / save / restore-check <ファイル>');
    if (process.env.SMILE_PERSISTENT_MOUNT_PATH) {
      const settings = persistentReviewSettings(process.env); verifyPersistentReviewStore(settings);
      directory = settings.directory; backupRoot = settings.backupRoot; projectRoot = settings.runtime.SMILE_BACKUP_PROJECT_DIR;
    }
    if (process.env.SMILE_VERIFICATION_EPHEMERAL === '1') throw new Error('一時的な検証環境ではDropboxを接続しません。');
    const manager = createAutomaticBackup(directory, { enabled: true, backupRoot, projectRoot }); manager.status();
    const service = createDropboxBackup(directory, { manager, backupRoot });
    if (action === 'status') {
      const current = service.status(); console.log(current.configured ? `Dropbox保存先：${current.folder}` : 'Dropboxは未設定です。');
      if (current.latest) { console.log('保存・照合の最終成功：' + current.latest.saved_at); print(current.latest.check); }
      if (current.failed_at) console.log('その後の保存に失敗した記録があります。接続・権限・容量を確認してください。');
    } else if (action === 'save') {
      if (!service.status().configured) throw new Error('先にDropboxの接続設定を行ってください。');
      const result = await service.sync(true); if (result?.latest) print(result.latest.check);
    } else {
      if (existsSync(dropboxConnectionPath(directory, backupRoot))) throw new Error('Dropboxは設定済みです。既存の暗号化設定を上書きしません。');
      console.log('Dropboxに専用共有フォルダを作成し、研究会メンバーへ共有してから進めてください。');
      console.log('接続後は、起動中のシステムが暗号化バックアップを自動保存します。');
      const folder = (await ask('Dropbox内の共有フォルダ（空欄なら /smileバックアップ）：')) || '/smileバックアップ';
      const clientId = await ask('Dropbox専用アプリのApp key：'), authorization = dropboxAuthorization(clientId);
      console.log('次のDropbox公式URLで、ご自身のアカウントとアプリ権限を確認して許可してください。'); console.log(authorization.url);
      if (process.platform === 'darwin') { const browser = spawn('open', [authorization.url], { stdio: 'ignore' }); browser.on('error', () => {}); }
      const code = await ask('Dropboxに表示された認証コード（非表示）：', true);
      const connection = await connectDropbox({ client_id: clientId, code, verifier: authorization.verifier, folder });
      console.log('接続先フォルダ：' + connection.folder);
      console.log(process.env.SMILE_PERSISTENT_MOUNT_PATH
        ? 'サーバーのバックアップ用パスワードを設定します。これまでのDropboxコピーと同じ専用パスワードを使うと、メンバーは同じパスワードで復元確認できます。'
        : '研究会メンバーが復元確認に使う、新しいバックアップ専用パスワードを設定します。smileやDropboxのログインパスワードとは別にしてください。');
      const password = await ask('バックアップ用パスワード（12〜128文字、非表示）：', true), confirmation = await ask('もう一度入力（非表示）：', true);
      if (password !== confirmation) throw new Error('パスワードが一致しません。設定は保存していません。');
      const secret = recoveryKey(password); storeDropboxConnection(directory, { ...connection, ...secret }, backupRoot);
      console.log('接続設定を保存しました。復元用パスワードは、研究会の承認した別の連絡方法でメンバーへ共有してください。');
      console.log('Dropboxのフォルダや、このチャットにパスワードを保存しないでください。');
      console.log('最初の暗号化保存と、Dropboxからの取得・一時復元照合を行います。');
      const result = await service.sync(); if (result?.latest) print(result.latest.check);
    }
  }
} catch (error) {
  console.error(error?.constructor === Error || error?.name === 'TaskError' ? error.message : 'Dropboxの処理を完了できませんでした。設定・権限・接続を確認してください。'); process.exitCode = 1;
}
