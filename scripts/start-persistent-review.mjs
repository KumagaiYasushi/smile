import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { persistentReviewSettings, verifyPersistentReviewMount, verifyPersistentReviewStore, PersistentReviewError } from '../lib/persistent-review.ts';
import { createPersistentMaintenanceServer } from '../lib/persistent-maintenance.ts';
const project=resolve(dirname(fileURLToPath(import.meta.url)),'..');let child,maintenance;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{child?.kill(signal);maintenance?.close();});
try {
  const settings=persistentReviewSettings(process.env);
  if(process.env.SMILE_PERSISTENT_MAINTENANCE==='1'){
    verifyPersistentReviewMount(settings);
    const port=process.env.PORT??'3000';
    if(!/^\d+$/.test(port)||Number(port)<1||Number(port)>65535)throw new PersistentReviewError('待受ポートを確認してください。');
    maintenance=createPersistentMaintenanceServer();maintenance.listen(Number(port),'0.0.0.0');
    await once(maintenance,'listening');console.log('初回配置の準備中です。データやアカウントは作成していません。');
    await once(maintenance,'close');
  }else{
  verifyPersistentReviewStore(settings);
  console.log('専用ディスクと配置済みデータを確認しました。保存済みのログイン設定で起動します。');
  child=spawn(process.execPath,['scripts/verification.mjs','start','--production'],{cwd:project,env:settings.runtime,stdio:'inherit'});
  const [code]=await once(child,'exit');process.exitCode=code??1;
  }
} catch(error) {
  console.error(error instanceof PersistentReviewError?`保存先の確認エラー: ${error.message}`:'保存用サービスを起動できませんでした。設定値は表示していません。');process.exitCode=1;
}
