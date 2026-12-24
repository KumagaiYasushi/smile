import {readFileSync,lstatSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,dirname,join,parse,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const here=dirname(fileURLToPath(import.meta.url));
const target=resolve(process.argv[2]||join(homedir(),'SmileLocal','smile-mac-review-20261209'));
let created=false;
function safe(path){let p=parse(resolve(path)).root;for(const part of resolve(path).slice(p.length).split('/').filter(Boolean)){p=join(p,part);try{if(lstatSync(p).isSymbolicLink())throw new Error('リンクを含む場所にはインストールしません');}catch(e){if(e.code==='ENOENT')return;throw e;}}}
try{
 if(process.argv.length>3)throw new Error('指定する保存先は1か所だけです');
 if(Number(process.versions.node.split('.')[0])<24)throw new Error('Node.js 24以降で実行してください');
 safe(target);
 try{lstatSync(target);throw new Error('保存先が既にあります。上書きしていません: '+target);}catch(e){if(e.code!=='ENOENT')throw e;}
 const manifest=JSON.parse(readFileSync(join(here,'manifest.json'),'utf8'));
 if(!Array.isArray(manifest)||manifest.length<10||manifest.length>10000)throw new Error('配布ファイルの一覧を確認できません');
 const paths=new Set();let total=0;
 const files=manifest.map(row=>{
  if(!row||typeof row.path!=='string'||isAbsolute(row.path)||row.path.includes('\\')||row.path.includes('\0')||row.path.split('/').some(p=>!p||p==='.'||p==='..'||['.git','data','node_modules','.next'].includes(p)||p.startsWith('.env'))||paths.has(row.path)||typeof row.sha256!=='string'||!/^[a-f0-9]{64}$/.test(row.sha256))throw new Error('配布ファイルの一覧が不正です');
  paths.add(row.path);const from=join(here,'source',row.path);safe(from);if(!lstatSync(from).isFile())throw new Error('配布ファイルを確認できません');
  const bytes=readFileSync(from);total+=bytes.length;if(total>100*1024*1024||createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw new Error('配布ファイルの検証に失敗しました: '+row.path);
  return{path:row.path,bytes};
 });
 if(!paths.has('package-lock.json')||!paths.has('scripts/review-mac.sh')||!paths.has('scripts/review-restart-setup.mjs'))throw new Error('必要な起動ファイルが不足しています');
 mkdirSync(dirname(target),{recursive:true,mode:0o700});safe(dirname(target));mkdirSync(target,{mode:0o700});created=true;
 for(const file of files){const to=join(target,file.path);mkdirSync(dirname(to),{recursive:true,mode:0o700});writeFileSync(to,file.bytes,{flag:'wx',mode:file.path.endsWith('.sh')?0o700:0o600});}
 writeFileSync(join(target,'review-install.json'),JSON.stringify({kind:'smile-review-restart',version:1,installed_at:new Date().toISOString()}),{flag:'wx',mode:0o600});
 console.log('新しい確認用システムを配置しました。削除したデータの復元ではありません。');
 console.log('本体の保存先: '+target);
 console.log('今回のメール全員選択まで含まれています。以前の更新ファイルを順番に適用する必要はありません。');
 console.log('次は本体フォルダで bash scripts/review-mac.sh を実行してください。初回に新しい確認用パスワードを設定します。');
}catch(error){if(created)rmSync(target,{recursive:true,force:true});console.error(error instanceof Error?error.message:'新しい確認用システムを配置できませんでした');process.exitCode=1;}
