import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import { persistentReviewSettings, verifyPersistentReviewStore } from '../lib/persistent-review.ts';
const env={SMILE_PERSISTENT_MOUNT_PATH:'/var/data',SMILE_PERSISTENT_DATA_DIR:'/var/data/smile/verification',RENDER_EXTERNAL_URL:'https://persistent.example.invalid'};
test('persistent startup selects only an HTTPS-origin directory inside the declared disk, preserves proxy and keeps verification mode',()=>{
 const settings=persistentReviewSettings({...env,AUTH_MFA_KEY:'old-private-key',SMILE_VERIFICATION_EMAIL:'private@example.invalid',SMILE_VERIFICATION_PASSWORD:'private-password',SMILE_VERIFICATION_ROLE:'admin',SMILE_DATA_DIR:'/tmp/old-data',SMILE_VERIFICATION_EPHEMERAL:'1',HTTPS_PROXY:'http://proxy:8080',GMAIL_CLIENT_ID:'unused-client',GMAIL_CLIENT_SECRET:'unused-secret'});
 assert.equal(settings.directory,env.SMILE_PERSISTENT_DATA_DIR);assert.equal(settings.runtime.SMILE_DATA_DIR,settings.directory);assert.equal(settings.runtime.SMILE_VERIFICATION_EPHEMERAL,'0');assert.equal(settings.runtime.SMILE_VERIFICATION_MODE,'1');assert.equal(settings.runtime.HTTPS_PROXY,'http://proxy:8080');
 assert.equal(settings.backupRoot,'/var/data/smile-backups');assert.equal(settings.runtime.SMILE_REVIEW_BACKUP_ROOT,settings.backupRoot);assert.equal(settings.runtime.SMILE_AUTOMATIC_BACKUP,'1');
 assert.throws(()=>persistentReviewSettings({...env,SMILE_PERSISTENT_DATA_DIR:'/var/data/smile-backups/current'}));
 for(const key of ['AUTH_MFA_KEY','SMILE_VERIFICATION_EMAIL','SMILE_VERIFICATION_PASSWORD','SMILE_VERIFICATION_ROLE','GMAIL_CLIENT_ID','GMAIL_CLIENT_SECRET'])assert.equal(settings.runtime[key],undefined);
 for(const patch of [{SMILE_PERSISTENT_MOUNT_PATH:'/'},{SMILE_PERSISTENT_MOUNT_PATH:'relative'},{SMILE_PERSISTENT_DATA_DIR:'/tmp/store'},{SMILE_PERSISTENT_DATA_DIR:'/var/data'},{SMILE_PERSISTENT_DATA_DIR:'/var/data/../../tmp/store'},{RENDER_EXTERNAL_URL:'http://insecure.example.invalid'},{RENDER_EXTERNAL_URL:'https://user:PRIVATE-SECRET@example.invalid'}])assert.throws(()=>persistentReviewSettings({...env,...patch}),error=>!error.message.includes('PRIVATE-SECRET'));
});
test('an unfinished initial import blocks normal startup even if valid data files exist',()=>{
 const f=fixture();try{
  mkdirSync(join(f.mount,'.smile-initial-import-lock'));writeFileSync(join(f.mount,'.smile-initial-import-lock','owner.json'),'{}');
  assert.throws(()=>verifyPersistentReviewStore(f.settings,f.mountInfo),/未完了/);
  assert.ok(readdirSync(f.data).includes('runtime.json'));
 }finally{f.close();}
});
function fixture(){const mount=mkdtempSync(join(tmpdir(),'smile-persistent-')),data=join(mount,'smile/verification');mkdirSync(data,{recursive:true,mode:0o700});const key=randomBytes(32).toString('hex');writeFileSync(join(data,'runtime.json'),JSON.stringify({mfa_key:key}),{mode:0o600});writeFileSync(join(data,'verification.json'),JSON.stringify({kind:'smile-verification'}),{mode:0o600});const db=new Database(join(data,'seminars.db'));db.exec('CREATE TABLE marker(id INTEGER)');db.close();const settings=persistentReviewSettings({...env,SMILE_PERSISTENT_MOUNT_PATH:mount,SMILE_PERSISTENT_DATA_DIR:data});const mountInfo=`100 1 8:1 / ${mount} rw - ext4 /dev/volume rw`;return{mount,data,key,settings,mountInfo,close:()=>rmSync(mount,{recursive:true,force:true})};}
test('mounted initialized data is only read; missing mount, DB or key never creates a replacement or exposes values',()=>{
 const f=fixture();try{
  const files=()=>Object.fromEntries(readdirSync(f.data).map(n=>[n,readFileSync(join(f.data,n))]));const before=files();verifyPersistentReviewStore(f.settings,f.mountInfo);assert.deepEqual(files(),before);
  assert.throws(()=>verifyPersistentReviewStore(f.settings,''),/マウント/);rmSync(join(f.data,'runtime.json'));assert.throws(()=>verifyPersistentReviewStore(f.settings,f.mountInfo),error=>!error.message.includes(f.key));assert.ok(!readdirSync(f.data).includes('runtime.json'));
 }finally{f.close();}
});
test('linked, malformed, public settings or non-private data directories are refused without initializers',()=>{
 for(const kind of ['link','bad-key','public-key','public-folder','bad-db']){const f=fixture();try{
  if(kind==='link'){rmSync(join(f.data,'runtime.json'));symlinkSync(join(f.data,'verification.json'),join(f.data,'runtime.json'));}
  if(kind==='bad-key')writeFileSync(join(f.data,'runtime.json'),JSON.stringify({mfa_key:'PRIVATE-BAD-KEY'}));
  if(kind==='public-key')chmodSync(join(f.data,'runtime.json'),0o644);
  if(kind==='public-folder')chmodSync(f.data,0o755);
  if(kind==='bad-db')writeFileSync(join(f.data,'seminars.db'),'PRIVATE-BROKEN-DB');
  assert.throws(()=>verifyPersistentReviewStore(f.settings,f.mountInfo),error=>!error.message.includes('PRIVATE-')&&!error.message.includes(f.key));
 }finally{f.close();}}
});
