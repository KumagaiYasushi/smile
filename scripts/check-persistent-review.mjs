import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
const mount=mkdtempSync(join(tmpdir(),'smile-persistent-check-')),data=join(mount,'smile','verification'),password=randomBytes(24).toString('base64url'),email='persistent@example.invalid',origin='https://persistent.example.invalid',base='http://localhost:3303';
let server,logs='';
// Isolated test emulates a mounted filesystem. The actual launcher always reads
// /proc/self/mountinfo and has no environment variable to bypass mount checks.
const hook=join(mount,'mount-test-hook.mjs');
writeFileSync(hook,`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const read=fs.readFileSync;fs.readFileSync=(path,...args)=>String(path)==='/proc/self/mountinfo'?${JSON.stringify(`100 1 8:1 / ${mount} rw - ext4 /dev/fixture rw\n`)}:read(path,...args);syncBuiltinESMExports();`,{mode:0o600});
const env={...process.env,PORT:'3303',SMILE_PERSISTENT_MOUNT_PATH:mount,SMILE_PERSISTENT_DATA_DIR:data,SMILE_PERSISTENT_ORIGIN:origin,NODE_OPTIONS:[process.env.NODE_OPTIONS??'',`--import=${hook}`].filter(Boolean).join(' ')};
async function start(){logs='';server=spawn(process.execPath,['scripts/start-persistent-review.mjs'],{env,stdio:['ignore','pipe','pipe']});server.stdout.on('data',v=>{logs=(logs+v).slice(-4000);});server.stderr.on('data',v=>{logs=(logs+v).slice(-4000);});for(let i=0;i<300&&!logs.includes('Ready in');i++){if(server.exitCode!==null)throw new Error('isolated persistent startup failed');await delay(100);}assert.ok(logs.includes('Ready in'));assert.ok(!logs.includes(password));}
async function stop(){if(server&&server.exitCode===null){const stopped=once(server,'exit');server.kill('SIGTERM');await stopped;}server=null;}
async function login(){const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(response.status,200);const cookie=response.headers.get('set-cookie');assert.match(cookie,/Secure/);return{Origin:origin,Cookie:cookie.split(';')[0],'Content-Type':'application/json'};}
try{
 mkdirSync(join(mount,'smile'),{mode:0o700});
 const setup=spawnSync(process.execPath,['scripts/verification.mjs','setup',email],{env:{...process.env,SMILE_VERIFICATION_DATA_DIR:data},input:JSON.stringify({password}),encoding:'utf8'});assert.equal(setup.status,0,'synthetic setup');
 const key=readFileSync(join(data,'runtime.json')),readAuth=()=>{const db=new Database(join(data,'seminars.db'),{readonly:true});try{return db.prepare('SELECT id,email,role,password_hash,mfa_secret FROM auth_users ORDER BY id').all();}finally{db.close();}},auth=readAuth();
 await start();let headers=await login();let events=await(await fetch(base+'/api/seminars',{headers})).json();assert.equal(events.length,3);
 const made=await fetch(base+'/api/seminars',{method:'POST',headers,body:JSON.stringify({name:'【架空】再起動後に保持するイベント',event_type:'SEMINAR',occurrence_type:'SINGLE',dates:['2027-06-01']})});assert.equal(made.status,201);const event=await made.json();
 const person=await fetch(`${base}/api/seminars/${event.id}/participants`,{method:'POST',headers,body:JSON.stringify({name:'【架空】保持対象',role:'dentist',email:'keep@example.invalid',amount_due:8000,paid_amount:8800,payment_status:'paid',payment_method:'bank_transfer'})});assert.equal(person.status,201);const participant=await person.json();
 const issued=await fetch(`${base}/api/seminars/${event.id}/participants/${participant.id}/receipt`,{method:'POST',headers});assert.equal(issued.status,200);const receipt=(await issued.json()).receipt;
 await stop();await start();headers=await login();events=await(await fetch(base+'/api/seminars',{headers})).json();assert.equal(events.length,4);assert.ok(events.some(e=>e.id===event.id&&e.name===event.name));
 const people=await(await fetch(`${base}/api/seminars/${event.id}/participants`,{headers})).json();assert.equal(people[0].paid_amount,8800);const kept=await(await fetch(`${base}/api/seminars/${event.id}/participants/${participant.id}/receipt`,{headers})).json();assert.equal(kept.amount??kept.receipt?.amount,8800);assert.equal(kept.receipt_number??kept.receipt?.receipt_number,receipt.receipt_number);
 await stop();assert.deepEqual(readFileSync(join(data,'runtime.json')),key);assert.deepEqual(readAuth(),auth);
 renameSync(join(data,'runtime.json'),join(data,'runtime.saved'));const failed=spawnSync(process.execPath,['scripts/start-persistent-review.mjs'],{env,encoding:'utf8',timeout:5000});assert.equal(failed.status,1);assert.ok(!existsSync(join(data,'runtime.json')));assert.ok(!failed.stderr.includes(password));assert.deepEqual(readAuth(),auth);renameSync(join(data,'runtime.saved'),join(data,'runtime.json'));
 console.log('PASS: mounted-storage rehearsal; existing account/password/key retained; event, paid8800 and original receipt survive restart; missing key fails without creating data or resetting credentials. Real Render disk/deploy tests remain pending.');
}catch{console.error('FAIL: サーバー保存用起動の隔離テストに失敗しました。資格情報を含むログは表示していません。');process.exitCode=1;}
finally{await stop();rmSync(mount,{recursive:true,force:true});}
