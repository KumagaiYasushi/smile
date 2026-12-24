import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { createAutomaticBackup } from '../lib/automatic-backup.ts';
import { encryptSnapshot, recoveryKey } from '../lib/backup-archive.ts';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';
const mount=mkdtempSync(join(tmpdir(),'smile-persistent-check-')),data=join(mount,'smile','verification'),password=randomBytes(24).toString('base64url'),email='persistent@example.invalid',origin='https://persistent.example.invalid',base='http://localhost:3303';
let server,browser,logs='',stage='maintenance';
// Isolated test emulates a mounted filesystem. The actual launcher always reads
// /proc/self/mountinfo and has no environment variable to bypass mount checks.
const hook=join(mount,'mount-test-hook.mjs');
writeFileSync(hook,`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const read=fs.readFileSync;fs.readFileSync=(path,...args)=>String(path)==='/proc/self/mountinfo'?${JSON.stringify(`100 1 8:1 / ${mount} rw - ext4 /dev/fixture rw\n`)}:read(path,...args);syncBuiltinESMExports();`,{mode:0o600});
const env={...process.env,PORT:'3303',SMILE_PERSISTENT_MOUNT_PATH:mount,SMILE_PERSISTENT_DATA_DIR:data,SMILE_PERSISTENT_ORIGIN:origin,NODE_OPTIONS:[process.env.NODE_OPTIONS??'',`--import=${hook}`].filter(Boolean).join(' ')};
async function start(maintenance=false){logs='';server=spawn(process.execPath,['scripts/start-persistent-review.mjs'],{env:{...env,SMILE_PERSISTENT_MAINTENANCE:maintenance?'1':'0'},stdio:['ignore','pipe','pipe']});server.stdout.on('data',v=>{logs=(logs+v).slice(-4000);});server.stderr.on('data',v=>{logs=(logs+v).slice(-4000);});const ready=maintenance?'初回配置の準備中':'Ready in';for(let i=0;i<300&&!logs.includes(ready);i++){if(server.exitCode!==null)throw new Error('isolated persistent startup failed');await delay(100);}assert.ok(logs.includes(ready));assert.ok(!logs.includes(password));}
async function stop(){if(server&&server.exitCode===null){const stopped=once(server,'exit');server.kill('SIGTERM');await stopped;}server=null;}
async function login(){const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(response.status,200);const cookie=response.headers.get('set-cookie');assert.match(cookie,/Secure/);return{Origin:origin,Cookie:cookie.split(';')[0],'Content-Type':'application/json'};}
try{
 await start(true);assert.equal((await fetch(base+'/healthz')).status,200);assert.equal((await fetch(base+'/api/seminars')).status,503);assert.ok(!existsSync(data));await stop();
 stage='initial import';
 const source=join(mount,'source-app/data/verification');
 const setup=spawnSync(process.execPath,['scripts/verification.mjs','setup',email],{env:{...process.env,SMILE_VERIFICATION_DATA_DIR:source},input:JSON.stringify({password}),encoding:'utf8'});assert.equal(setup.status,0,'synthetic source setup');
 const sourceManager=createAutomaticBackup(source,{enabled:true,backupRoot:join(mount,'source-backups')});
 const snapshot=await sourceManager.save('manual'),archive=join(mount,'initial.smilebackup');
 await sourceManager.withVerifiedSnapshot(snapshot,async directory=>encryptSnapshot(directory,archive,recoveryKey(password)));
 const imported=spawnSync(process.execPath,['scripts/import-persistent-review.mjs',archive],{env,input:JSON.stringify({password}),encoding:'utf8',timeout:30000});
 assert.equal(imported.status,0,'actual initial-import CLI');assert.ok(!imported.stdout.includes(password));assert.ok(!imported.stderr.includes(password));
 const key=readFileSync(join(data,'runtime.json')),readAuth=()=>{const db=new Database(join(data,'seminars.db'),{readonly:true});try{return db.prepare('SELECT id,email,role,password_hash,mfa_secret FROM auth_users ORDER BY id').all();}finally{db.close();}},auth=readAuth();
 stage='normal startup and backup';
 await start();assert.equal((await fetch(base+'/healthz')).status,200);let headers=await login();let events=await(await fetch(base+'/api/seminars',{headers})).json();assert.equal(events.length,3);
 const made=await fetch(base+'/api/seminars',{method:'POST',headers,body:JSON.stringify({name:'【架空】再起動後に保持するイベント',event_type:'SEMINAR',occurrence_type:'SINGLE',dates:['2027-06-01']})});assert.equal(made.status,201);const event=await made.json();
 const person=await fetch(`${base}/api/seminars/${event.id}/participants`,{method:'POST',headers,body:JSON.stringify({name:'【架空】保持対象',role:'dentist',email:'keep@example.invalid',amount_due:8000,paid_amount:8800,payment_status:'paid',payment_method:'bank_transfer'})});assert.equal(person.status,201);const participant=await person.json();
 const issued=await fetch(`${base}/api/seminars/${event.id}/participants/${participant.id}/receipt`,{method:'POST',headers});assert.equal(issued.status,200);const receipt=(await issued.json()).receipt;
 const saved=await fetch(base+'/api/backups/automatic',{method:'POST',headers,body:JSON.stringify({action:'save'})});assert.equal(saved.status,200);assert.equal((await saved.json()).check.paid_total,'8800');
 const backups=await(await fetch(base+'/api/backups/automatic',{headers})).json();assert.equal(backups.supported,true);assert.equal(backups.storage,'server');assert.ok(backups.path.startsWith(join(mount,'smile-backups/automatic')));assert.ok(backups.items.length>0);
 const dropboxStatus=spawnSync(process.execPath,['scripts/dropbox-backup.mjs','status'],{env,encoding:'utf8',timeout:5000});assert.equal(dropboxStatus.status,0);assert.ok(dropboxStatus.stdout.includes('Dropboxは未設定'));
 await stop();await start();headers=await login();events=await(await fetch(base+'/api/seminars',{headers})).json();assert.equal(events.length,4);assert.ok(events.some(e=>e.id===event.id&&e.name===event.name));
 const people=await(await fetch(`${base}/api/seminars/${event.id}/participants`,{headers})).json();assert.equal(people[0].paid_amount,8800);const kept=await(await fetch(`${base}/api/seminars/${event.id}/participants/${participant.id}/receipt`,{headers})).json();assert.equal(kept.amount??kept.receipt?.amount,8800);assert.equal(kept.receipt_number??kept.receipt?.receipt_number,receipt.receipt_number);
 stage='server backup browser display';
 browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium',headless:true});
 const context=await browser.newContext({viewport:{width:1280,height:900},locale:'ja-JP',timezoneId:'Asia/Tokyo'});
 const [cookieName,...cookieValue]=headers.Cookie.split('=');await context.addCookies([{name:cookieName,value:cookieValue.join('='),url:origin,secure:true,httpOnly:true,sameSite:'Lax'}]);
 await context.route('**/*',async route=>{const request=route.request(),url=new URL(request.url());if(url.origin!==origin)return route.abort();const response=await route.fetch({url:base+url.pathname+url.search,headers:{...request.headers(),host:url.host,'x-forwarded-host':url.host,'x-forwarded-proto':'https'},maxRedirects:0});await route.fulfill({response});});
 const page=await context.newPage(),browserErrors=[];page.on('pageerror',e=>browserErrors.push(e.message));
 await page.goto(origin+'/backups');await expect(page.getByRole('heading',{name:'保存先（サーバー内）',exact:true})).toBeVisible();
 await expect(page.getByText('このサーバーの保存領域に保存しています。',{exact:false})).toBeVisible();
 await expect(page.getByText('このMac内です。',{exact:false})).toHaveCount(0);
 mkdirSync('test-results/persistent-review',{recursive:true});await page.screenshot({path:'test-results/persistent-review/desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:'test-results/persistent-review/mobile.png',fullPage:true});
 assert.deepEqual(browserErrors,[]);await browser.close();browser=null;
 stage='missing key health and restart';
 renameSync(join(data,'runtime.json'),join(data,'runtime.health'));const unhealthy=await fetch(base+'/healthz');assert.equal(unhealthy.status,503);assert.deepEqual(await unhealthy.json(),{status:'unavailable'});renameSync(join(data,'runtime.health'),join(data,'runtime.json'));
 await stop();assert.deepEqual(readFileSync(join(data,'runtime.json')),key);assert.deepEqual(readAuth(),auth);
 renameSync(join(data,'runtime.json'),join(data,'runtime.saved'));const failed=spawnSync(process.execPath,['scripts/start-persistent-review.mjs'],{env,encoding:'utf8',timeout:5000});assert.equal(failed.status,1);assert.ok(!existsSync(join(data,'runtime.json')));assert.ok(!failed.stderr.includes(password));assert.deepEqual(readAuth(),auth);renameSync(join(data,'runtime.saved'),join(data,'runtime.json'));
 console.log('PASS: maintenance, encrypted import CLI, server backup API/worker, desktop/mobile server-location display, Dropbox path, health checks, original login/key, paid8800 and receipt across restart. Real Render disk/deploy/load tests remain pending.');
}catch{console.error('FAIL: サーバー保存用起動の隔離テストに失敗しました（'+stage+'）。資格情報を含むログは表示していません。');process.exitCode=1;}
finally{await browser?.close();await stop();rmSync(mount,{recursive:true,force:true});}
