import { createInterface } from 'node:readline/promises';
import { persistentReviewSettings, verifyPersistentReviewStore, PersistentReviewError } from '../lib/persistent-review.ts';
import { parseMigrationSource, requireEmptyMigrationTarget, importDropboxMigration } from '../lib/dropbox-migration.ts';
import { dropboxAuthorization, connectDropbox, createDropboxBackup } from '../lib/dropbox-backup.ts';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';

async function ask(label, hidden = false) {
  if (!process.stdin.isTTY) throw new PersistentReviewError('Render画面内の認証済みShellで実行してください。');
  if (!hidden) { const input = createInterface({ input: process.stdin, output: process.stdout }); try { const value = (await input.question(label)).trim(); if (value.length > 4096) throw new Error(); return value; } finally { input.close(); } }
  process.stdout.write(label); process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '', ended = false;
    const finish = error => { if (ended) return; ended = true; process.stdin.off('data', receive); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); if (error) reject(error); else resolve(value); };
    function receive(chunk) { for (const c of chunk) { if (c === '\u0003') return finish(new Error()); if (c === '\r' || c === '\n') return finish(); if (c === '\u007f' || c === '\b') value = [...value].slice(0, -1).join(''); else if (c >= ' ') value += c; if (value.length > 4096) return finish(new Error()); } }
    process.stdin.on('data', receive);
  });
}
try {
  if (process.argv.length !== 2) throw new Error();
  const settings = persistentReviewSettings(process.env); requireEmptyMigrationTarget(settings);
  const source = parseMigrationSource(JSON.parse(await ask('Mac補助ツールでコピーした移行の確認情報を貼り付けてEnter：')));
  console.log('Dropbox共有先：' + source.folder); console.log('選択した保存名：' + source.file_name);
  const authorization = dropboxAuthorization(source.client_id);
  console.log('次のDropbox公式URLをブラウザで開き、ご自身のアプリと権限を確認して許可してください。'); console.log(authorization.url);
  const code = await ask('Dropboxの認証コード（非表示）：', true);
  const connection = await connectDropbox({ client_id: source.client_id, code, verifier: authorization.verifier, folder: source.folder });
  const password = await ask('これまでのDropboxバックアップ用パスワード（非表示）：', true);
  const check = await importDropboxMigration(settings, source, connection, password); verifyPersistentReviewStore(settings);
  console.log(`データの初回配置が完了しました。全${check.tables}テーブル・DB定義・ログイン設定がMacの最終コピーと一致しました。`);
  console.log(`イベント${check.counts.events}件／参加者${check.counts.participants}件／領収書${check.counts.receipts}件／下書き${check.counts.drafts}件`);
  if (check.paid_total !== null) console.log('入金合計：¥' + BigInt(check.paid_total).toLocaleString('ja-JP'));
  console.log('続いて、サーバーからの保存・実Dropboxからの取得・一時復元照合を確認します。');
  try {
    const manager = createAutomaticBackup(settings.directory, { enabled: true, backupRoot: settings.backupRoot, projectRoot: settings.runtime.SMILE_BACKUP_PROJECT_DIR, storage: 'server' });
    const result = await createDropboxBackup(settings.directory, { manager, backupRoot: settings.backupRoot }).sync(true);
    if (!result?.latest) throw new Error();
    console.log('サーバーからのDropbox保存・取得・一時復元照合も完了しました。'); console.log('新しい保存名：' + result.latest.file_name);
    console.log('準備モードは継続しています。確認後に通常起動へ切り替えてください。');
  } catch {
    console.error('データ配置と接続設定の保存は完了しています。サーバーのDropbox保存は要確認です。再配置せず、node scripts/dropbox-backup.mjs save で再確認してください。'); process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof PersistentReviewError ? error.message : '移行を完了できませんでした。認可・確認情報・バックアップ用パスワードを確認してください。秘密値や生の設定ファイルは表示しないでください。'); process.exitCode = 1;
}
