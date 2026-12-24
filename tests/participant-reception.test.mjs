import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseReceptionChange, receptionLabel } from '../types/participant-reception.ts';

const url = name => new URL(`../lib/${name}.ts`, import.meta.url).href;
function inDatabase(script) {
  const directory = mkdtempSync(join(tmpdir(), 'smile-reception-'));
  try {
    execFileSync(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      import {execFileSync} from 'node:child_process';
      const {getDb,createSeminar,updateSeminar,createParticipant,getParticipantById,updateParticipant}=await import(${JSON.stringify(url('db'))});
      const {initParticipantReceptionSchema,readParticipantReception,saveParticipantReception}=await import(${JSON.stringify(url('participant-reception'))});
      const {createReceiptStore}=await import(${JSON.stringify(url('receipts'))});
      const db=getDb();
      db.exec('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER); INSERT INTO auth_users VALUES(1,1),(2,0)');
      const eventInput={event_type:'SEMINAR',occurrence_type:'SINGLE',name:'架空の受付確認',dates:['2027-01-01'],content:'',lecturer_name:'架空講師',assistant_members:[],fee_dental_hygienist:10000,fee_dentist:10000,fee_other:0,target_participants:'',venue:'架空会場',venue_fee:0,sns_announcement:'',lecturer_invitation_sent:false,photo_received:false,abstract_300_requested:false,abstract_800_requested:false,receipt_issued:false,notes:''};
      const event=createSeminar(eventInput);
      const pInput={name:'架空参加者',receipt_name:'',role:'dentist',email:'person@example.invalid',phone:'',payment_status:'paid',payment_method:'bank_transfer',paid_amount:8800,amount_due:10000,attended:false,receipt_number:'',notes:''};
      const person=createParticipant({...pInput,seminar_id:event.id},1);
      const quote=name=>'"'+name.replaceAll('"','""')+'"';
      const tables=()=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('participant_reception','participant_reception_history') ORDER BY name").all().map(row=>row.name);
      const snapshot=()=>Object.fromEntries(tables().map(name=>[name,db.prepare('SELECT * FROM '+quote(name)).all()]));
      const state=()=>readParticipantReception(db,event.id,person.id);
      const allRecords=()=>({...snapshot(),participant_reception:db.prepare('SELECT * FROM participant_reception ORDER BY participant_id').all(),participant_reception_history:db.prepare('SELECT * FROM participant_reception_history ORDER BY participant_id,revision').all()});
      ${script}
      if(db.open)db.close();
    `], { cwd: directory, env: { ...process.env, SMILE_DATA_DIR: directory }, stdio: 'pipe' });
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('reception accepts three explicit states, strict revisions and no financial fields', () => {
  assert.equal(receptionLabel(null), '未設定（既存の申込）');
  for (const [status,label] of [['pending','受付確認待ち'],['confirmed','受付確定'],['cancelled','キャンセル']]) {
    assert.equal(receptionLabel(status), label);
    assert.deepEqual(parseReceptionChange({status,expected_revision:0}), {status,expected_revision:0});
  }
  for (const status of [null,'','paid','waiting','__proto__','toString',1,{},[]]) assert.throws(()=>parseReceptionChange({status,expected_revision:0}));
  for (const revision of [null,undefined,'1',-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER]) assert.throws(()=>parseReceptionChange({status:'pending',expected_revision:revision}));
  for (const input of [null,[],{}, {status:'pending'}, {status:'confirmed',expected_revision:0,paid_amount:0}]) assert.throws(()=>parseReceptionChange(input));
});

test('new registrations start pending; manual state changes retain all business records and issued receipts', () => inDatabase(`
  assert.deepEqual(state(),{reception_status:'pending',reception_revision:1});
  assert.equal(person.reception_status,'pending');
  const receipt=createReceiptStore(db).issue(event.id,person.id,1).receipt;
  assert.equal(receipt.amount,8800);
  const before=snapshot();
  let revision=1;
  for(const status of ['confirmed','cancelled','pending','confirmed']) {
    assert.deepEqual(saveParticipantReception(db,event.id,person.id,{status,expected_revision:revision},1),{reception_status:status,reception_revision:++revision});
    assert.equal(getParticipantById(person.id).reception_status,status);
    assert.deepEqual(snapshot(),before,'no payment, attendance, participant, receipt, mail or other business mutation');
  }
  const audit=db.prepare('SELECT * FROM participant_reception_history WHERE participant_id=? ORDER BY revision').all(person.id);
  assert.deepEqual(audit.map(row=>[row.before_status,row.after_status,row.actor_id]),[[null,'pending',1],['pending','confirmed',1],['confirmed','cancelled',1],['cancelled','pending',1],['pending','confirmed',1]]);
  for(const row of audit)assert.equal(new Date(row.changed_at).toISOString(),row.changed_at);
  const changes=db.prepare('SELECT total_changes() n').get().n;
  saveParticipantReception(db,event.id,person.id,{status:'confirmed',expected_revision:revision},1);
  assert.equal(db.prepare('SELECT total_changes() n').get().n,changes);
  updateParticipant(person.id,{notes:'架空の連絡メモ'},1);
  assert.equal(state().reception_status,'confirmed','ordinary participant editing preserves reception');
`));

test('unpaid registrations can be confirmed; paid registrations can remain pending or cancelled', () => inDatabase(`
  const unpaid=createParticipant({...pInput,seminar_id:event.id,name:'架空未入金',payment_status:'unpaid',paid_amount:null},1);
  saveParticipantReception(db,event.id,unpaid.id,{status:'confirmed',expected_revision:1},1);
  assert.equal(getParticipantById(unpaid.id).payment_status,'unpaid');
  assert.equal(getParticipantById(unpaid.id).paid_amount,null);
  assert.equal(getParticipantById(person.id).reception_status,'pending');
  saveParticipantReception(db,event.id,person.id,{status:'cancelled',expected_revision:1},1);
  assert.equal(getParticipantById(person.id).paid_amount,8800);
  assert.equal(getParticipantById(person.id).payment_status,'paid');
`));

test('stale revisions including ABA changes cannot overwrite reception state', () => inDatabase(`
  saveParticipantReception(db,event.id,person.id,{status:'confirmed',expected_revision:1},1);
  saveParticipantReception(db,event.id,person.id,{status:'cancelled',expected_revision:2},1);
  saveParticipantReception(db,event.id,person.id,{status:'confirmed',expected_revision:3},1);
  const before=db.prepare('SELECT * FROM participant_reception_history').all();
  for(const status of ['pending','confirmed','cancelled'])assert.throws(()=>saveParticipantReception(db,event.id,person.id,{status,expected_revision:2},1),error=>error.status===409);
  assert.deepEqual(state(),{reception_status:'confirmed',reception_revision:4});
  assert.deepEqual(db.prepare('SELECT * FROM participant_reception_history').all(),before);
`));

test('scoping, active actors and constraints reject invalid writes without business mutations', () => inDatabase(`
  const other=createSeminar({...eventInput,name:'別の架空イベント'});
  const before=snapshot(),current=state();
  for(const [eventId,participantId] of [[other.id,person.id],[event.id,999999]]) {
    assert.throws(()=>readParticipantReception(db,eventId,participantId),error=>error.status===404);
    assert.throws(()=>saveParticipantReception(db,eventId,participantId,{status:'confirmed',expected_revision:1},1),error=>error.status===404);
  }
  for(const actor of [0,2,999999])assert.throws(()=>saveParticipantReception(db,event.id,person.id,{status:'confirmed',expected_revision:1},actor),error=>error.status===403);
  for(const status of ['bad',null])assert.throws(()=>db.prepare('UPDATE participant_reception SET status=? WHERE participant_id=?').run(status,person.id));
  for(const revision of [0,-1,0.5,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>db.prepare('UPDATE participant_reception SET revision=? WHERE participant_id=?').run(revision,person.id));
  assert.throws(()=>updateParticipant(person.id,{reception_status:'confirmed'},1));
  assert.deepEqual(snapshot(),before);assert.deepEqual(state(),current);
`));

test('audit failures roll back both state changes and new registration creation', () => inDatabase(`
  const before=snapshot(),current=state(),history=db.prepare('SELECT * FROM participant_reception_history').all();
  db.exec("CREATE TRIGGER fail_reception_audit BEFORE INSERT ON participant_reception_history BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
  assert.throws(()=>saveParticipantReception(db,event.id,person.id,{status:'cancelled',expected_revision:1},1),/synthetic audit failure/);
  assert.throws(()=>createParticipant({...pInput,seminar_id:event.id,name:'架空の失敗する追加'},1),/synthetic audit failure/);
  assert.deepEqual(state(),current);assert.deepEqual(db.prepare('SELECT * FROM participant_reception_history').all(),history);assert.deepEqual(snapshot(),before);
`));

test('upgrade leaves all existing rows exact and historical reception unknown; restart does not backfill', () => inDatabase(`
  createReceiptStore(db).issue(event.id,person.id,1);
  db.exec('DROP TABLE participant_reception_history; DROP TABLE participant_reception');
  const before=snapshot();
  initParticipantReceptionSchema(db);
  assert.deepEqual(snapshot(),before);
  assert.deepEqual(state(),{reception_status:null,reception_revision:0});
  assert.equal(getParticipantById(person.id).reception_status,null);
  assert.equal(db.prepare('SELECT count(*) n FROM participant_reception_history').get().n,0);
  db.close();
  const output=execFileSync(process.execPath,['--input-type=module','--eval',
    'const {getDb,getParticipantById}=await import('+JSON.stringify(${JSON.stringify(url('db'))})+');const db=getDb();console.log(JSON.stringify({status:getParticipantById('+person.id+').reception_status,records:db.prepare("SELECT count(*) n FROM participant_reception_history").get().n}));db.close();'],{env:process.env,stdio:'pipe'});
  assert.deepEqual(JSON.parse(output.toString()),{status:null,records:0});
`));

test('full events reject new pending registrations atomically and retain payments, receipts, audits, mail and sequences', () => inDatabase(`
  createReceiptStore(db).issue(event.id,person.id,1);
  updateSeminar(event.id,{capacity:1});
  const before=allRecords();
  for(const payment_status of ['paid','unpaid'])assert.throws(()=>createParticipant({...pInput,seminar_id:event.id,name:'架空の満席時の追加',payment_status,paid_amount:payment_status==='paid'?8800:null},1),error=>error.status===409&&error.message.includes('定員に達している'));
  assert.deepEqual(allRecords(),before);
`));

test('cancellation frees a slot; returning requires a free slot; existing occupied states can change at or above capacity', () => inDatabase(`
  const receipt=createReceiptStore(db).issue(event.id,person.id,1).receipt;
  updateSeminar(event.id,{capacity:1});
  saveParticipantReception(db,event.id,person.id,{status:'cancelled',expected_revision:1},1);
  const next=createParticipant({...pInput,seminar_id:event.id,name:'架空の空席への申込',payment_status:'unpaid',paid_amount:null},1);
  const before=allRecords();
  for(const status of ['pending','confirmed'])assert.throws(()=>saveParticipantReception(db,event.id,person.id,{status,expected_revision:2},1),error=>error.status===409);
  assert.deepEqual(allRecords(),before);
  updateSeminar(event.id,{capacity:2});
  saveParticipantReception(db,event.id,person.id,{status:'pending',expected_revision:2},1);
  saveParticipantReception(db,event.id,person.id,{status:'confirmed',expected_revision:3},1);
  updateSeminar(event.id,{capacity:0});
  saveParticipantReception(db,event.id,person.id,{status:'pending',expected_revision:4},1);
  saveParticipantReception(db,event.id,next.id,{status:'confirmed',expected_revision:1},1);
  saveParticipantReception(db,event.id,person.id,{status:'cancelled',expected_revision:5},1);
  assert.throws(()=>createParticipant({...pInput,seminar_id:event.id},1),error=>error.status===409);
  assert.deepEqual(createReceiptStore(db).get(event.id,person.id),receipt);
  assert.equal(getParticipantById(person.id).paid_amount,8800);
`));

test('unknown legacy registrations block new bookings and returns but can be resolved one at a time within capacity', () => inDatabase(`
  const legacy1=createParticipant({...pInput,seminar_id:event.id,name:'架空旧申込1'},1);
  const legacy2=createParticipant({...pInput,seminar_id:event.id,name:'架空旧申込2'},1);
  const cancelled=createParticipant({...pInput,seminar_id:event.id,name:'架空キャンセル済'},1);
  saveParticipantReception(db,event.id,cancelled.id,{status:'cancelled',expected_revision:1},1);
  for(const p of [legacy1,legacy2]) {
    db.prepare('DELETE FROM participant_reception_history WHERE participant_id=?').run(p.id);
    db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(p.id);
  }
  updateSeminar(event.id,{capacity:2});
  const before=allRecords();
  assert.throws(()=>createParticipant({...pInput,seminar_id:event.id},1),error=>error.status===409&&error.message.includes('未設定'));
  assert.throws(()=>saveParticipantReception(db,event.id,cancelled.id,{status:'pending',expected_revision:2},1),error=>error.status===409&&error.message.includes('未設定'));
  assert.deepEqual(allRecords(),before);
  saveParticipantReception(db,event.id,legacy1.id,{status:'confirmed',expected_revision:0},1);
  assert.throws(()=>saveParticipantReception(db,event.id,legacy2.id,{status:'pending',expected_revision:0},1),error=>error.status===409&&error.message.includes('定員に達している'));
  saveParticipantReception(db,event.id,legacy2.id,{status:'cancelled',expected_revision:0},1);
  assert.equal(readParticipantReception(db,event.id,legacy1.id).reception_status,'confirmed');
  assert.equal(readParticipantReception(db,event.id,legacy2.id).reception_status,'cancelled');
`));

test('unset capacity remains unset; explicit zero prevents any new occupied registration', () => inDatabase(`
  createParticipant({...pInput,seminar_id:event.id,name:'架空の定員未設定時の追加'},1);
  assert.equal(db.prepare('SELECT capacity FROM seminars WHERE id=?').get(event.id).capacity,null);
  const zero=createSeminar({...eventInput,name:'架空定員0',capacity:0});
  const before=allRecords();
  assert.throws(()=>createParticipant({...pInput,seminar_id:zero.id},1),error=>error.status===409);
  assert.deepEqual(allRecords(),before);
`));

test('no-op saves at capacity do not write or bypass revision and active-actor checks', () => inDatabase(`
  updateSeminar(event.id,{capacity:1});
  const changes=db.prepare('SELECT total_changes() n').get().n;
  saveParticipantReception(db,event.id,person.id,{status:'pending',expected_revision:1},1);
  assert.equal(db.prepare('SELECT total_changes() n').get().n,changes);
  assert.throws(()=>saveParticipantReception(db,event.id,person.id,{status:'pending',expected_revision:0},1),error=>error.status===409&&error.message.includes('ほかの操作'));
  assert.throws(()=>saveParticipantReception(db,event.id,person.id,{status:'pending',expected_revision:1},2),error=>error.status===403);
`));

test('two independent processes competing for the last slot create exactly one pending registration', () => inDatabase(`
  updateSeminar(event.id,{capacity:2});
  const {execFile}=await import('node:child_process');
  const run=name=>new Promise((resolve,reject)=>{
    const source='const {getDb,createParticipant}=await import('+JSON.stringify(${JSON.stringify(url('db'))})+');const db=getDb();try{createParticipant('+JSON.stringify({...pInput,seminar_id:event.id,name,payment_status:'unpaid',paid_amount:null})+',1);console.log("created");}catch(error){if(error.status!==409)throw error;console.log("full");}finally{db.close();}';
    execFile(process.execPath,['--input-type=module','--eval',source],{env:process.env},(error,out)=>error?reject(error):resolve(out.trim()));
  });
  const results=await Promise.all([run('架空の同時申込A'),run('架空の同時申込B')]);
  assert.deepEqual(results.sort(),['created','full']);
  assert.equal(db.prepare('SELECT count(*) n FROM participants WHERE seminar_id=?').get(event.id).n,2);
  assert.equal(db.prepare("SELECT count(*) n FROM participant_reception WHERE seminar_id=? AND status='pending'").get(event.id).n,2);
`));
