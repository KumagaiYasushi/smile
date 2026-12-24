import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createReceiptMailStore} from '../lib/receipt-mail.ts';
import {createReceiptStore} from '../lib/receipts.ts';
import {createReceiptNameStore} from '../lib/receipt-addressee.ts';
import {createMailHistoryStore} from '../lib/mail-history.ts';
import {createParticipantMailStore} from '../lib/participant-mail.ts';
import {TaskError} from '../types/task.ts';
const dir=mkdtempSync(join(tmpdir(),'smile-receipt-mail-'));process.env.SMILE_DATA_DIR=dir;
const {getDb,createSeminar,createParticipant,updateParticipant}=await import('../lib/db.ts');
const db=getDb();db.exec("CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER,email TEXT);INSERT INTO auth_users VALUES(1,1,'sender@example.invalid'),(2,1,'second@example.invalid'),(3,0,'inactive@example.invalid')");
after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
function fixture(){
  const event=createSeminar({name:'架空メール確認',event_type:'SEMINAR',occurrence_type:'SINGLE',dates:['2027-06-01'],event_times:{},content:'',lecturer_name:'',assistant_members:[],fee_dental_hygienist:8000,fee_dentist:8000,fee_other:8000,target_participants:'',venue:'架空会場',venue_fee:0,sns_announcement:'',notes:''},1);
  const p=createParticipant({seminar_id:event.id,name:'架空参加者',receipt_name:'架空医院 御中',email:'person@example.invalid',payment_status:'paid',payment_method:'bank_transfer',paid_amount:8800,amount_due:8000},1);
  const calls=[];let sender='sender@example.invalid';
  const gateway={status:()=>({configured:true,connected:true,email:sender}),request:async(actor,path,options)=>{calls.push({actor,path,options});return {id:'mock-id'};}};
  const store=createReceiptMailStore(db,gateway);
  const issue=()=>createReceiptStore(db).issue(event.id,p.id,1).receipt;
  const preview=async(draftPatch={})=>{const info=store.read(event.id,p.id,1);return store.prepare(event.id,p.id,1,{context:info.context,draft:{...info.draft,...draftPatch}});};
  const send=(v)=>store.send(event.id,p.id,1,{token:v.token,confirmed:true},'https://example.invalid');
  return {event,p,store,gateway,calls,issue,preview,send,changeSender:()=>{sender='changed@example.invalid';}};
}
test('read/preview do not issue, mutate payments or send; latest corrected receipt PDF is exactly the sent/archive PDF',async()=>{
  const f=fixture();assert.equal(f.store.read(f.event.id,f.p.id,1).receipt,null);await assert.rejects(()=>f.preview(),/先に領収書/);assert.equal(f.calls.length,0);
  const original=f.issue(),before=db.prepare('SELECT * FROM participants WHERE id=?').get(f.p.id);
  createReceiptNameStore(db).save(original,{name:'架空訂正医院 御中',expected_revision:0},1);
  const v=await f.preview({to:'alternate@example.invalid',body:'確認済みの本文です。'}),pdf=f.store.pdf(f.event.id,f.p.id,1,v.token);
  assert.equal(v.receipt.revision,1);assert.equal(v.receipt.name,'架空訂正医院 御中');assert.equal(v.receipt.amount,8800);assert.equal(f.calls.length,0);
  assert.deepEqual(db.prepare('SELECT * FROM participants WHERE id=?').get(f.p.id),before);
  assert.deepEqual(createReceiptStore(db).get(f.event.id,f.p.id),original);
  assert.equal((await f.send(v)).phase,'SENT');assert.equal(f.calls.length,1);
  const mime=Buffer.from(JSON.parse(f.calls[0].options.body).raw,'base64url').toString();assert.ok(mime.includes('To: alternate@example.invalid'));
  const encoded=mime.split('filename="receipt.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split('\r\n--')[0];assert.deepEqual(Buffer.from(encoded.replace(/\r\n/g,''),'base64'),pdf);
  const history=createMailHistoryStore(db),item=history.list({event_id:f.event.id}).items[0];assert.equal(history.detail(item.id).body,'確認済みの本文です。');assert.deepEqual(history.attachment(item.id).pdf,pdf);assert.equal(history.attachment(item.id).receipt.addressee_correction.revision,1);
  await assert.rejects(()=>f.send(v),{status:409});assert.equal(f.calls.length,1);
});
test('parallel operators and double clicks claim exactly one delivery',async()=>{
  const f=fixture();f.issue();const a=await f.preview(),b=await f.preview();
  const results=await Promise.allSettled([f.send(a),f.send(b),f.send(a)]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.calls.length,1);
});
test('stale receipt, recipient, sender, reception, expired and actor-scoped reviews cannot send',async()=>{
  for(const change of ['receipt','email','sender','reception','expired','actor']){
    const f=fixture(),r=f.issue(),v=await f.preview();
    if(change==='receipt')createReceiptNameStore(db).save(r,{name:'変更された宛名',expected_revision:0},1);
    if(change==='email')updateParticipant(f.p.id,{email:'new@example.invalid'},1);
    if(change==='sender')f.changeSender();
    if(change==='reception')db.prepare("UPDATE participant_reception SET status='cancelled' WHERE participant_id=?").run(f.p.id);
    if(change==='expired')db.prepare("UPDATE participant_receipt_mail_reviews SET expires_at='2020-01-01' WHERE participant_id=?").run(f.p.id);
    if(change==='actor'){await assert.rejects(()=>f.store.send(f.event.id,f.p.id,2,{token:v.token,confirmed:true},'https://example.invalid'),{status:409});assert.throws(()=>f.store.pdf(f.event.id,f.p.id,2,v.token),{status:409});}
    else await assert.rejects(()=>f.send(v),{status:409});
    assert.equal(f.calls.length,0,change);
  }
});
test('legacy queued/BLOCKED payment records never send on dispatch and remain intact; application still sends',async()=>{
  const f=fixture(),auto=createParticipantMailStore(db),config=auto.read(f.event.id);
  auto.save(f.event.id,{settings:{enabled:true,bank_id:1,consultation_url:'',homework:''},version:0,banks:config.banks.map(b=>({...b,details:'架空口座'})),banks_version:config.banks_version},1,f.gateway);
  auto.onParticipant(f.p,null);const before=db.prepare("SELECT * FROM participant_mail_outbox WHERE participant_id=? AND kind='PAYMENT'").get(f.p.id);
  await auto.dispatch(f.event.id,f.gateway,'https://example.invalid');assert.equal(f.calls.length,1);assert.deepEqual(db.prepare("SELECT * FROM participant_mail_outbox WHERE participant_id=? AND kind='PAYMENT'").get(f.p.id),before);assert.equal(f.store.read(f.event.id,f.p.id,1).receipt,null);
  await auto.dispatch(f.event.id,f.gateway,'https://example.invalid');assert.equal(f.calls.length,1);
});
test('uncertain delivery never resends; known rejection needs new individual confirmation',async()=>{
  for(const known of [false,true]){
    const f=fixture();f.issue();f.gateway.request=async()=>{f.calls.push('send');throw known?new TaskError('rejected',424):new Error('timeout');};
    const v=await f.preview();assert.equal((await f.send(v)).phase,known?'BLOCKED':'UNKNOWN');
    await assert.rejects(()=>f.send(v),{status:409});
    if(!known)await assert.rejects(()=>f.preview(),{status:409});
    else {const again=await f.preview();assert.notEqual(again.token,v.token);}
    await createParticipantMailStore(db).dispatch(f.event.id,f.gateway,'https://example.invalid');assert.equal(f.calls.length,1);
  }
});
test('verification runtime rejects send even for a forged direct API-style call with complete mock connection',async()=>{
  const f=fixture();f.issue();const v=await f.preview();process.env.SMILE_VERIFICATION_MODE='1';
  try{await assert.rejects(()=>f.send(v),{status:403});assert.equal(f.calls.length,0);}finally{delete process.env.SMILE_VERIFICATION_MODE;}
});
test('invalid drafts/confirmation and missing/out-of-event users do not claim a delivery',async()=>{
  const f=fixture();f.issue();await assert.rejects(()=>f.preview({to:'a@example.invalid\nBcc: b@example.invalid'}),{status:400});
  const v=await f.preview();await assert.rejects(()=>f.store.send(f.event.id,f.p.id,1,{token:v.token,confirmed:false},'https://example.invalid'),{status:400});
  assert.throws(()=>f.store.read(f.event.id+999,f.p.id,1),{status:404});assert.throws(()=>f.store.read(f.event.id,f.p.id,3),{status:403});assert.equal(f.calls.length,0);
});

test('uncertain manual delivery reconciles through its original sender without sending again',async()=>{
  const f=fixture();f.issue();const v=await f.preview();f.gateway.request=async()=>{f.calls.push('initial-send');throw new Error('accepted but timed out');};
  await f.send(v);const job=db.prepare("SELECT * FROM participant_mail_outbox WHERE participant_id=? AND kind='PAYMENT'").get(f.p.id);
  db.prepare("UPDATE outbound_mail_history SET started_at='2020-01-01T00:00:00Z' WHERE source='PARTICIPANT' AND source_id=?").run(job.id);
  const gateway={...f.gateway,request:async(actor,path)=>{assert.equal(actor,1);assert.notEqual(path,'/messages/send');return path.startsWith('/messages?')?{messages:[{id:'reconciled'}]}:{id:'reconciled',labelIds:['SENT'],payload:{headers:[{name:'Message-ID',value:job.message_id},{name:'To',value:job.recipient}]}};}};
  assert.equal((await createMailHistoryStore(db).sync(1,{...gateway,status:()=>({connected:true,email:'wrong@example.invalid'})})).updated,0);
  assert.equal((await createMailHistoryStore(db).sync(1,gateway)).updated,1);assert.equal(f.store.read(f.event.id,f.p.id,1).phase,'SENT');await assert.rejects(()=>f.preview(),{status:409});assert.equal(f.calls.length,1);
});
