import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseInitialReception} from '../types/participant-reception.ts';

const url=name=>new URL(`../lib/${name}.ts`,import.meta.url).href;
function inDatabase(script) {
  const directory=mkdtempSync(join(tmpdir(),'smile-waitlist-'));
  try {
    execFileSync(process.execPath,['--input-type=module','--eval',`
      import assert from 'node:assert/strict';
      import {execFileSync,execFile} from 'node:child_process';
      const {getDb,createSeminar,updateSeminar,createParticipant,getParticipantById}=await import(${JSON.stringify(url('db'))});
      const {initParticipantReceptionSchema,readParticipantReception,saveParticipantReception}=await import(${JSON.stringify(url('participant-reception'))});
      const {readParticipantWaitlist,saveWaitlistSettings}=await import(${JSON.stringify(url('participant-waitlist'))});
      const {createReceiptStore}=await import(${JSON.stringify(url('receipts'))});
      const db=getDb();db.exec('CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER);INSERT INTO auth_users VALUES(1,1),(2,0)');
      const eventInput={event_type:'SEMINAR',occurrence_type:'SINGLE',name:'架空の待機管理',dates:['2027-01-01'],content:'',lecturer_name:'架空講師',assistant_members:[],fee_dental_hygienist:10000,fee_dentist:10000,fee_other:0,target_participants:'',venue:'架空会場',venue_fee:0,sns_announcement:'',lecturer_invitation_sent:false,photo_received:false,abstract_300_requested:false,abstract_800_requested:false,receipt_issued:false,notes:''};
      const event=createSeminar(eventInput);
      const pInput={name:'架空の参加者',receipt_name:'',role:'dentist',email:'person@example.invalid',phone:'',payment_status:'paid',payment_method:'bank_transfer',paid_amount:8800,amount_due:10000,attended:false,receipt_number:'',notes:''};
      const person=createParticipant({...pInput,seminar_id:event.id},1);
      const list=()=>readParticipantWaitlist(db,event.id);
      const enable=()=>saveWaitlistSettings(db,event.id,{enabled:true,expected_revision:0},1);
      const wait=name=>createParticipant({...pInput,name,seminar_id:event.id,payment_status:'unpaid',paid_amount:null},1,'waitlisted');
      const snapshot=()=>Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(({name})=>[name,db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"').all()]));
      const legacy=()=>{for(const table of ['participant_reception','participant_reception_history']){
        const sql=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table).sql;
        const body=sql.slice(sql.indexOf('(')).replaceAll("'pending','confirmed','cancelled','waitlisted'","'pending','confirmed','cancelled'");
        db.exec('CREATE TABLE old_'+table+' '+body+';INSERT INTO old_'+table+' SELECT * FROM '+table+';DROP TABLE '+table+';ALTER TABLE old_'+table+' RENAME TO '+table);
      }};
      ${script}
      if(db.open)db.close();
    `],{cwd:directory,env:{...process.env,SMILE_DATA_DIR:directory},stdio:'pipe'});
  }finally{rmSync(directory,{recursive:true,force:true});}
}

test('new registrations accept only explicit pending or waitlisted destinations',()=>{
  assert.equal(parseInitialReception(undefined),'pending');
  assert.equal(parseInitialReception('waitlisted'),'waitlisted');
  for(const value of [null,'confirmed','cancelled','__proto__',1,{},[]])assert.throws(()=>parseInitialReception(value));
});

test('waitlist is off by default and settings are event-scoped, versioned, audited and cannot strand active waiters',()=>inDatabase(`
  assert.deepEqual(list(),{enabled:false,revision:0,entries:[]});
  const before=snapshot();assert.throws(()=>wait('架空の無効時の登録'),error=>error.status===409);assert.deepEqual(snapshot(),before);
  assert.equal(enable().enabled,true);
  const other=createSeminar({...eventInput,name:'架空の別イベント'});
  assert.equal(readParticipantWaitlist(db,other.id).enabled,false);
  assert.throws(()=>saveWaitlistSettings(db,event.id,{enabled:false,expected_revision:0},1),error=>error.status===409);
  assert.throws(()=>saveWaitlistSettings(db,event.id,{enabled:false,expected_revision:1},2),error=>error.status===403);
  for(const value of [null,[],{}, {enabled:1,expected_revision:1},{enabled:true,expected_revision:1,extra:true}])assert.throws(()=>saveWaitlistSettings(db,event.id,value,1));
  const p=wait('架空の待機者');
  assert.throws(()=>saveWaitlistSettings(db,event.id,{enabled:false,expected_revision:1},1),error=>error.status===409);
  saveParticipantReception(db,event.id,p.id,{status:'cancelled',expected_revision:1},1);
  assert.equal(saveWaitlistSettings(db,event.id,{enabled:false,expected_revision:1},1).enabled,false);
  assert.equal(db.prepare('SELECT count(*) n FROM event_waitlist_settings_history').get().n,2);
`));

test('full and zero-capacity events can explicitly record waiters without using seats or queuing application mail',()=>inDatabase(`
  const receipt=createReceiptStore(db).issue(event.id,person.id,1).receipt;
  enable();updateSeminar(event.id,{capacity:0});
  const mail=db.prepare('SELECT * FROM participant_mail_outbox').all(),raw=db.prepare('SELECT * FROM participants WHERE id=?').get(person.id);
  assert.throws(()=>createParticipant({...pInput,seminar_id:event.id},1),error=>error.status===409);
  const p=wait('架空の満席の待機者');assert.equal(p.reception_status,'waitlisted');
  assert.equal(list().entries[0].participant_id,p.id);
  assert.deepEqual(db.prepare('SELECT * FROM participant_mail_outbox').all(),mail);
  assert.deepEqual(db.prepare('SELECT * FROM participants WHERE id=?').get(person.id),raw);
  assert.deepEqual(createReceiptStore(db).get(event.id,person.id),receipt);
`));

test('FIFO follows waitlist entry order, no-op saves retain position, and rejoining goes to the end',()=>inDatabase(`
  enable();const later=wait('架空の後の申込');
  saveParticipantReception(db,event.id,person.id,{status:'waitlisted',expected_revision:1},1);
  assert.deepEqual(list().entries.map(p=>p.participant_id),[later.id,person.id]);
  const before=snapshot();saveParticipantReception(db,event.id,later.id,{status:'waitlisted',expected_revision:1},1);assert.deepEqual(snapshot(),before);
  saveParticipantReception(db,event.id,later.id,{status:'cancelled',expected_revision:1},1);
  saveParticipantReception(db,event.id,later.id,{status:'waitlisted',expected_revision:2},1);
  assert.deepEqual(list().entries.map(p=>p.participant_id),[person.id,later.id]);
  const entries=db.prepare('SELECT * FROM participant_waitlist_entries WHERE participant_id=? ORDER BY id').all(later.id);
  assert.equal(entries.length,2);assert.ok(entries[0].left_at);assert.equal(entries[1].left_at,null);
`));

test('only the current head can be manually confirmed with capacity and resolved states; normal bookings cannot skip the queue',()=>inDatabase(`
  enable();const a=wait('架空先頭'),b=wait('架空次候補');updateSeminar(event.id,{capacity:1});
  const before=snapshot();
  assert.throws(()=>saveParticipantReception(db,event.id,a.id,{status:'confirmed',expected_revision:1},1),error=>error.status===409);
  assert.throws(()=>saveParticipantReception(db,event.id,b.id,{status:'confirmed',expected_revision:1},1),error=>error.status===409&&error.message.includes('先頭'));
  assert.deepEqual(snapshot(),before);
  updateSeminar(event.id,{capacity:3});
  assert.throws(()=>createParticipant({...pInput,seminar_id:event.id},1),error=>error.status===409&&error.message.includes('キャンセル待ち'));
  assert.throws(()=>saveParticipantReception(db,event.id,a.id,{status:'pending',expected_revision:1},1),error=>error.status===409);
  db.prepare('DELETE FROM participant_reception_history WHERE participant_id=?').run(person.id);db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(person.id);
  assert.throws(()=>saveParticipantReception(db,event.id,a.id,{status:'confirmed',expected_revision:1},1),error=>error.status===409&&error.message.includes('未設定'));
  saveParticipantReception(db,event.id,person.id,{status:'confirmed',expected_revision:0},1);
  updateSeminar(event.id,{capacity:null});
  assert.throws(()=>saveParticipantReception(db,event.id,a.id,{status:'confirmed',expected_revision:1},1),error=>error.status===409&&error.message.includes('定員を設定'));
  updateSeminar(event.id,{capacity:3});
  saveParticipantReception(db,event.id,a.id,{status:'confirmed',expected_revision:1},1);
  assert.equal(list().entries[0].participant_id,b.id);
  assert.equal(readParticipantReception(db,event.id,b.id).reception_status,'waitlisted');
  assert.throws(()=>saveParticipantReception(db,event.id,a.id,{status:'confirmed',expected_revision:1},1),error=>error.status===409);
`));

test('audit failure rolls back queue entries, order, state, new participant IDs and setting changes',()=>inDatabase(`
  enable();const a=wait('架空の待機者');updateSeminar(event.id,{capacity:3});
  const before=snapshot();
  db.exec("CREATE TRIGGER fail_wait_audit BEFORE INSERT ON participant_reception_history BEGIN SELECT RAISE(ABORT,'synthetic wait audit failure'); END");
  assert.throws(()=>wait('架空の失敗する待機登録'),/synthetic wait audit failure/);
  assert.throws(()=>saveParticipantReception(db,event.id,a.id,{status:'confirmed',expected_revision:1},1),/synthetic wait audit failure/);
  assert.deepEqual(snapshot(),before);
  db.exec('DROP TRIGGER fail_wait_audit');saveParticipantReception(db,event.id,a.id,{status:'cancelled',expected_revision:1},1);
  db.exec("CREATE TRIGGER fail_wait_setting BEFORE INSERT ON event_waitlist_settings_history BEGIN SELECT RAISE(ABORT,'synthetic setting audit failure'); END");
  const settings=snapshot();
  assert.throws(()=>saveWaitlistSettings(db,event.id,{enabled:false,expected_revision:1},1),/synthetic setting audit failure/);
  assert.deepEqual(snapshot(),settings);
`));

test('legacy three-state reception schemas migrate with exact rows, receipts, audit, sequences, indexes and triggers',()=>inDatabase(`
  createReceiptStore(db).issue(event.id,person.id,1);legacy();
  db.exec('CREATE TABLE waitlist_migration_trigger_log(value INTEGER);CREATE INDEX reception_actor_test ON participant_reception(changed_by);CREATE TRIGGER reception_history_test AFTER UPDATE ON participant_reception BEGIN INSERT INTO waitlist_migration_trigger_log VALUES(NEW.revision); END');
  const before=snapshot();initParticipantReceptionSchema(db);initParticipantReceptionSchema(db);
  assert.deepEqual(snapshot(),before);
  assert.ok(db.prepare("SELECT sql FROM sqlite_master WHERE name='participant_reception'").get().sql.includes("'waitlisted'"));
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='reception_actor_test'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='reception_history_test'").get());
  assert.deepEqual(list(),{enabled:false,revision:0,entries:[]});
  db.close();
  const result=execFileSync(process.execPath,['--input-type=module','--eval','const {getDb}=await import('+JSON.stringify(${JSON.stringify(url('db'))})+');const db=getDb();console.log(JSON.stringify(db.prepare("SELECT * FROM participant_reception ORDER BY participant_id").all()));db.close();'],{env:process.env,stdio:'pipe'});
  assert.deepEqual(JSON.parse(result.toString()),before.participant_reception);
`));

test('unexpected references abort the complete schema migration without modifying either legacy table',()=>inDatabase(`
  legacy();db.exec('CREATE TABLE reception_external_ref(participant_id INTEGER,revision INTEGER,FOREIGN KEY(participant_id,revision) REFERENCES participant_reception_history(participant_id,revision));INSERT INTO reception_external_ref VALUES('+person.id+',1)');
  const before=snapshot();
  assert.throws(()=>initParticipantReceptionSchema(db),error=>error.status===500);
  assert.deepEqual(snapshot(),before);
  for(const table of ['participant_reception','participant_reception_history'])assert.ok(!db.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(table).sql.includes("'waitlisted'"));
`));

test('two independent promotion attempts for one remaining seat promote only the first waiter',()=>inDatabase(`
  enable();updateSeminar(event.id,{capacity:2});const a=wait('架空先頭'),b=wait('架空次候補');
  const run=p=>new Promise((resolve,reject)=>{
    const source='const {getDb}=await import('+JSON.stringify(${JSON.stringify(url('db'))})+');const {saveParticipantReception}=await import('+JSON.stringify(${JSON.stringify(url('participant-reception'))})+');const db=getDb();try{saveParticipantReception(db,'+event.id+','+p.id+',{status:"confirmed",expected_revision:1},1);console.log("promoted");}catch(error){if(error.status!==409)throw error;console.log("blocked");}finally{db.close();}';
    execFile(process.execPath,['--input-type=module','--eval',source],{env:process.env},(error,out)=>error?reject(error):resolve(out.trim()));
  });
  assert.deepEqual(await Promise.all([run(a),run(b)]),['promoted','blocked']);
  assert.equal(readParticipantReception(db,event.id,a.id).reception_status,'confirmed');
  assert.equal(readParticipantReception(db,event.id,b.id).reception_status,'waitlisted');
`));
