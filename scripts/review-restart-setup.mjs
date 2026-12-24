import {existsSync,lstatSync,mkdirSync,readFileSync,writeFileSync,chmodSync,mkdtempSync,copyFileSync,rmSync} from 'node:fs';
import {resolve,dirname,join,parse,sep} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const project=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const directory=join(project,'data','verification'),marker=join(directory,'review-restart.json');
function safe(path){let p=parse(resolve(path)).root;for(const part of resolve(path).slice(p.length).split('/').filter(Boolean)){p=join(p,part);try{if(lstatSync(p).isSymbolicLink())throw new Error('リンクを含む保存先には作成しません');}catch(e){if(e.code==='ENOENT')return;throw e;}}}
let db;
try{
  const install=JSON.parse(readFileSync(join(project,'review-install.json'),'utf8'));
  if(install.kind!=='smile-review-restart'||install.version!==1)throw new Error('再開用の新しい確認フォルダで実行してください');
  safe(directory);safe(marker);
  if(!existsSync(marker)){
    if(existsSync(directory)&&lstatSync(directory).isDirectory()&&(await import('node:fs')).readdirSync(directory).length)throw new Error('既存のデータがあるため、新規設定は行いません');
    mkdirSync(directory,{recursive:true,mode:0o700});chmodSync(directory,0o700);
    writeFileSync(marker,JSON.stringify({kind:'smile-review-restart',version:1,created_at:new Date().toISOString()}),{flag:'wx',mode:0o600});
  }
  const restart=JSON.parse(readFileSync(marker,'utf8'));
  if(restart.kind!=='smile-review-restart'||restart.version!==1)throw new Error('再開用データの識別設定を確認してください');
  for(const name of ['seminars.db','runtime.json','verification.json'])safe(join(directory,name));
  if(restart.initial_backup&&['seminars.db','runtime.json','verification.json'].some(name=>!existsSync(join(directory,name))))throw new Error('保存済みデータかログイン設定が見つかりません。新しい設定で置き換えず停止しました');
  const env={...process.env,SMILE_VERIFICATION_DATA_DIR:directory,SMILE_VERIFICATION_MODE:'1'};
  for(const key of Object.keys(env))if(key.startsWith('GMAIL_')||key.startsWith('AUTH_BOOTSTRAP_')||key==='AUTH_MFA_KEY')delete env[key];
  const setup=spawnSync(process.execPath,['scripts/verification.mjs','setup','review@example.invalid'],{cwd:project,env,stdio:'inherit'});
  if(setup.error||setup.status!==0)throw new Error('確認用の初回設定が完了していません。同じコマンドでやり直せます');
  process.env.SMILE_DATA_DIR=directory;process.env.SMILE_VERIFICATION_MODE='1';
  process.env.AUTH_MFA_KEY=JSON.parse(readFileSync(join(directory,'runtime.json'),'utf8')).mfa_key;
  const {getDb}=await import('../lib/db.ts');db=getDb();
  const actor=db.prepare('SELECT id FROM auth_users WHERE email=? AND active=1').get('review@example.invalid');
  if(!actor)throw new Error('確認用アカウントを確認してください');
  const {seedRestartSamples}=await import('./review-restart-samples.mjs');const created=await seedRestartSamples(db,actor.id);
  console.log(created?'新しい架空データを準備しました。以前の入力や下書きの復元ではありません。':'保存済みの確認用データとパスワードを保持しています。');
  if(!restart.initial_backup){
    const root=resolve(process.env.SMILE_REVIEW_BACKUP_ROOT||join(homedir(),'SmileBackups'));
    if(root===project||root.startsWith(project+sep))throw new Error('初回コピーの保存先はシステム本体の外に指定してください');
    safe(root);mkdirSync(root,{recursive:true,mode:0o700});
    const backup=mkdtempSync(join(root,'restart-20261209-'));chmodSync(backup,0o700);
    try{await db.backup(join(backup,'seminars.db'));chmodSync(join(backup,'seminars.db'),0o600);for(const file of ['runtime.json','verification.json','review-restart.json']){copyFileSync(join(directory,file),join(backup,file));chmodSync(join(backup,file),0o600);}writeFileSync(marker,JSON.stringify({...restart,initial_backup:backup}),{mode:0o600});console.log('初回データの別保存先: '+backup);}
    catch(e){rmSync(backup,{recursive:true,force:true});throw e;}
  }else console.log('初回データの別保存先: '+restart.initial_backup);
  console.log('ログイン: review@example.invalid（パスワードは初回にご自身で設定したもの）');
}catch(error){console.error(error instanceof Error?error.message:'再開用の設定を完了できませんでした');process.exitCode=1;}
finally{db?.close();}
