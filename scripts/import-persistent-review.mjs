import { persistentReviewSettings, verifyPersistentReviewStore, PersistentReviewError } from '../lib/persistent-review.ts';
import { importPersistentReview } from '../lib/persistent-review-import.ts';
import { readPassword } from './password-input.mjs';

try {
  if (process.argv.length !== 3) throw new PersistentReviewError('使い方：node scripts/import-persistent-review.mjs <暗号化バックアップ.smilebackup>');
  const settings = persistentReviewSettings(process.env);
  console.log('初回配置専用です。保存済みデータ・パスワード・キーを引き継ぎます。');
  console.log('Dropboxバックアップ用のパスワードを、ご自身のターミナルへ入力してください。');
  const password = await readPassword();
  const check = await importPersistentReview(settings, process.argv[2], password);
  verifyPersistentReviewStore(settings);
  console.log(`初回配置と照合が完了しました。全${check.tables}テーブル・DB定義・ログイン設定が一致しました。`);
  console.log(`イベント${check.counts.events}件／参加者${check.counts.participants}件／領収書${check.counts.receipts}件／下書き${check.counts.drafts}件`);
  if (check.paid_total !== null) console.log('入金合計：¥' + BigInt(check.paid_total).toLocaleString('ja-JP'));
  console.log('元のMacと暗号化ファイルは変更していません。移行元の確認結果と照合してから通常起動してください。');
} catch (error) {
  console.error(error instanceof PersistentReviewError ? error.message : '初回配置を完了できませんでした。暗号化ファイル・パスワード・保存先を確認してください。既存のデータは上書きしません。');
  process.exitCode = 1;
}
