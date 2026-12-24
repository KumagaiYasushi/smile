import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runServerPreflight, ServerPreflightError } from '../lib/server-preflight.ts';
const project=resolve(dirname(fileURLToPath(import.meta.url)),'..');
try {
  if(process.argv.length!==2)throw new ServerPreflightError('使い方：node scripts/server-preflight.mjs');
  const listener=spawnSync('lsof',['-nP','-iTCP:3300','-sTCP:LISTEN'],{stdio:'ignore'});
  if(listener.status===0)throw new ServerPreflightError('確認画面を起動しているターミナルで control + C を押して停止してから実行してください。');
  if(listener.error||listener.signal||listener.status!==1)throw new ServerPreflightError('確認画面が停止していることを確認できませんでした。');
  const result=await runServerPreflight(join(project,'data','verification'));
  const count=value=>value===null?'項目なし':`${value.toLocaleString('ja-JP')}件`;
  console.log('サーバー移行前のローカル確認が完了しました。');
  console.log(`イベント：${count(result.counts.events)}`);
  console.log(`参加者：${count(result.counts.participants)}`);
  console.log(`発行済み領収書：${count(result.counts.receipts)}`);
  console.log(`領収書の宛名訂正：${count(result.counts.receipt_revisions)}`);
  console.log(`ログインアカウント：${count(result.counts.accounts)}`);
  console.log(`入金済みの実入金額合計：${result.paid_total===null?'項目なし':`¥${BigInt(result.paid_total).toLocaleString('ja-JP')}`}`);
  console.log(`全${result.tables}テーブルの記録・DB定義・ログイン設定：コピー前後で一致`);
  console.log('確認用の一時コピーは削除しました。元データ・バックアップ・発行済み領収書は変更していません。');
  console.log('この確認はMac内のコピーだけで行いました。サーバーへの送信・公開・契約は行っていません。');
} catch(error) {
  console.error(error instanceof ServerPreflightError?error.message:'移行前の確認を完了できませんでした。元データと設定を保持してください。');process.exitCode=1;
}
