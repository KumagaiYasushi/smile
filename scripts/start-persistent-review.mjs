import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { persistentReviewSettings, verifyPersistentReviewStore, PersistentReviewError } from '../lib/persistent-review.ts';
const project=resolve(dirname(fileURLToPath(import.meta.url)),'..');let child;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child?.kill(signal));
try {
  const settings=persistentReviewSettings(process.env);verifyPersistentReviewStore(settings);
  console.log('専用ディスクと配置済みデータを確認しました。保存済みのログイン設定で起動します。');
  child=spawn(process.execPath,['scripts/verification.mjs','start','--production'],{cwd:project,env:settings.runtime,stdio:'inherit'});
  const [code]=await once(child,'exit');process.exitCode=code??1;
} catch(error) {
  console.error(error instanceof PersistentReviewError?`保存先の確認エラー: ${error.message}`:'保存用サービスを起動できませんでした。設定値は表示していません。');process.exitCode=1;
}
