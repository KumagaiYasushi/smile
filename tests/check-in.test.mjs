import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readCheckIn,saveCheckIn} from '../lib/check-in.ts';
import {parseCheckIn,searchCheckIn} from '../types/check-in.ts';
import {createReceiptStore} from '../lib/receipts.ts';
const directory=mkdtempSync(join(tmpdir(),'smile-check-in-'));process.env.SMILE_DATA_DIR=directory;
const {getDb,createSeminar,createParticipant}=await import('../lib/db.ts');const db=getDb();
db.exec("CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER,email TEXT);INSERT INTO auth_users VALUES(1,1,'operator@example.invalid'),(2,0,'inactive@example.invalid')");
after(()=>{db.close();rmSync(directory,{recursive:true,force:true});});
function fixture(state='confirmed'){
  const event=createSeminar({name:'【架空】当日受付',event_type:'SEMINAR',occurrence_type:'MULTIPLE',dates:['2027-06-01','2027-06-08'],event_times:{},content:'',lecturer_name:'',assistant_members:[],fee_dental_hygienist:8000,fee_dentist:8000,fee_other:0,target_participants:'',venue:'',venue_fee:0,sns_announcement:'',notes:''},1);
  const p=createParticipant({seminar_id:event.id,name:'【架空】参加者',email:'fake@example.invalid',phone:'090-0000-0000',role:'dentist',payment_method:'bank_transfer',payment_status:'paid',paid_amount:8800,amount_due:8000,notes:'送らない内部メモ',receipt_name:'【架空】医院 御中'},1);
  if(state===null)db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(p.id);else db.prepare('UPDATE participant_reception SET status=? WHERE participant_id=?').run(state,p.id);
  const person=()=>readCheckIn(db,event.id).participants[0];
  const save=(attended=true,version=person().version,confirmed=true)=>saveCheckIn(db,event.id,p.id,{attended,expected_version:version,reception_confirmed:confirmed},1);
  return {event,p,person,save};
}
function snapshot(){return Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(({name})=>[name,db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all()]));}
test('reading is inert and returns only reception/attendance/contact/payment labels without financial or receipt payloads',()=>{
  const f=fixture(),before=snapshot(),data=readCheckIn(db,f.event.id);assert.deepEqual(snapshot(),before);assert.equal(data.participants[0].attended,false);
  for(const secret of ['paid_amount','amount_due','receipt_name','notes','8800','内部メモ'])assert.ok(!JSON.stringify(data).includes(secret));
});
test('attendance-only save and cancellation preserve every business record except attendance and its existing update timestamp',()=>{
  const f=fixture();createReceiptStore(db).issue(f.event.id,f.p.id,1);const before=snapshot();assert.equal(f.save().participant.attended,true);assert.equal(f.person().attended,true);
  const after=snapshot();for(const [name,rows] of Object.entries(before)){
    if(name==='participants'){const strip=items=>items.map(({attended,updated_at,...rest})=>{void attended;void updated_at;return rest;});assert.deepEqual(strip(after[name]),strip(rows));}
    else assert.deepEqual(after[name],rows,name);
  }
  assert.equal(f.save(false).participant.attended,false);
  const afterCancel=snapshot();for(const [name,rows] of Object.entries(before))if(name!=='participants')assert.deepEqual(afterCancel[name],rows,name);
});
test('repeated requests target an explicit state and never toggle a successful result or write again',()=>{
  const f=fixture(),version=f.person().version;assert.equal(f.save(true,version).changed,true);const before=snapshot();assert.equal(f.save(true,version).changed,false);assert.deepEqual(snapshot(),before);
  const secondVersion=f.person().version;assert.equal(f.save(false,secondVersion).changed,true);const cancelled=snapshot();assert.equal(f.save(false,secondVersion).changed,false);assert.deepEqual(snapshot(),cancelled);
});
test('pending/unset need acknowledgement, cancelled/waitlisted cannot register, and attendance cancellation stays available',()=>{
  for(const state of ['pending',null]){const f=fixture(state);assert.throws(()=>f.save(true,f.person().version,false),{status:409});assert.equal(f.save().participant.attended,true);}
  for(const state of ['cancelled','waitlisted']){const f=fixture(state);assert.throws(()=>f.save(),{status:409});db.prepare('UPDATE participants SET attended=1 WHERE id=?').run(f.p.id);assert.equal(f.save(false).participant.attended,false);}
});
test('stale contact, payment, reception and same-second private edits require reread; scope, identity and extra fields are enforced',()=>{
  for(const field of ['name','email','notes','paid_amount','reception']){
    const f=fixture(),version=f.person().version;
    if(field==='reception')db.prepare("UPDATE participant_reception SET status='pending',revision=revision+1 WHERE participant_id=?").run(f.p.id);
    else if(field==='paid_amount')db.prepare('UPDATE participants SET paid_amount=paid_amount+1 WHERE id=?').run(f.p.id);
    else db.prepare('UPDATE participants SET '+field+'=? WHERE id=?').run('変更'+field,f.p.id);
    assert.throws(()=>f.save(true,version),{status:409},field);
  }
  const f=fixture(),body={attended:true,expected_version:f.person().version,reception_confirmed:true};
  assert.throws(()=>saveCheckIn(db,f.event.id+999,f.p.id,body,1),{status:404});assert.throws(()=>saveCheckIn(db,f.event.id,f.p.id,body,2),{status:403});assert.throws(()=>parseCheckIn({...body,payment_status:'paid'}),{status:400});assert.throws(()=>parseCheckIn({...body,attended:1}),{status:400});
});
test('search matches width-normalized names and contacts without mutating people',()=>{
  const people=[{name:'ＡＢＣ 医院',email:'Sample@example.invalid',phone:'090-0000-0001'},{name:'別の方',email:'other@example.invalid',phone:'090-0000-0002'}],before=structuredClone(people);
  for(const search of ['abc','SAMPLE@','0001'])assert.deepEqual(searchCheckIn(people,search),[people[0]]);assert.deepEqual(searchCheckIn(people,''),people);assert.deepEqual(people,before);
});
