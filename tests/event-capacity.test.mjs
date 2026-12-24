import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEventCapacity, eventCapacitySummary, receptionCapacitySummary } from '../types/event-capacity.ts';
import { countReceptionStates } from '../types/participant-reception.ts';

const dbUrl = new URL('../lib/db.ts', import.meta.url).href;
const receiptsUrl = new URL('../lib/receipts.ts', import.meta.url).href;
const capacityUrl = new URL('../lib/event-capacity.ts', import.meta.url).href;
function inDatabase(script) {
  const directory = mkdtempSync(join(tmpdir(), 'smile-capacity-'));
  try {
    execFileSync(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      const {getDb,createSeminar,updateSeminar,getSeminarById,createParticipant,updateParticipant,getParticipantsBySeminar}=await import(${JSON.stringify(dbUrl)});
      const {createReceiptStore}=await import(${JSON.stringify(receiptsUrl)});
      const {saveEventCapacity}=await import(${JSON.stringify(capacityUrl)});
      const db=getDb();
      db.exec("CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER,email TEXT); INSERT INTO auth_users VALUES(1,1,'operator@example.invalid')");
      const input={event_type:'SEMINAR',occurrence_type:'MULTIPLE',dates:['2027-01-01','2027-02-01'],event_times:{},lecturer_role:null,name:'架空の定員確認',content:'',lecturer_name:'',assistant_members:[],fee_dental_hygienist:10000,fee_dentist:10000,fee_other:0,target_participants:'',venue:'架空会場',venue_fee:0,sns_announcement:'',lecturer_invitation_sent:false,photo_received:false,abstract_300_requested:false,abstract_800_requested:false,receipt_issued:false,notes:''};
      const person={name:'架空参加者',receipt_name:'',role:'dentist',email:'',phone:'',amount_due:10000,payment_status:'paid',payment_method:'bank_transfer',paid_amount:8800,attended:false,receipt_number:'',notes:''};
      ${script}
      if(db.open)db.close();
    `], { cwd: directory, env: { ...process.env, SMILE_DATA_DIR: directory }, stdio: 'pipe' });
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('event capacity distinguishes explicit zero, unset and valid integer limits', () => {
  for (const value of [null, 0, 1, 20, Number.MAX_SAFE_INTEGER]) assert.equal(parseEventCapacity(value), value);
  for (const value of [undefined, '', '20', -1, 1.5, true, [], {}, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => parseEventCapacity(value));
});

test('capacity references distinguish available, full, exceeded and unconfigured without negative seats', () => {
  assert.deepEqual(eventCapacitySummary(null, 10), { status: 'unconfigured', remaining: null, excess: 0 });
  assert.deepEqual(eventCapacitySummary(5, 2), { status: 'available', remaining: 3, excess: 0 });
  assert.deepEqual(eventCapacitySummary(2, 2), { status: 'full', remaining: 0, excess: 0 });
  assert.deepEqual(eventCapacitySummary(1, 2), { status: 'over_capacity', remaining: 0, excess: 1 });
  assert.deepEqual(eventCapacitySummary(0, 0), { status: 'full', remaining: 0, excess: 0 });
  assert.deepEqual(eventCapacitySummary(0, 1), { status: 'over_capacity', remaining: 0, excess: 1 });
  assert.equal(eventCapacitySummary(Number.MAX_SAFE_INTEGER, 0).remaining, Number.MAX_SAFE_INTEGER);
  for (const count of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => eventCapacitySummary(5, count));
});

const registrations = (...states) => states.map(reception_status => ({ reception_status }));
test('pending holds and confirmed registrations consume seats; cancellations do not', () => {
  const people=registrations('confirmed','pending','cancelled','cancelled');
  assert.deepEqual(countReceptionStates(people),{pending:1,confirmed:1,cancelled:2,unset:0,waitlisted:0});
  assert.equal(receptionCapacitySummary(3,registrations('pending','waitlisted','waitlisted')).remaining,2);
  const full=receptionCapacitySummary(2,people);
  assert.equal(full.counted,2);assert.equal(full.remaining,0);assert.equal(full.status,'full');
  const available=receptionCapacitySummary(3,people);
  assert.equal(available.remaining,1);assert.equal(available.status,'available');
  const excess=receptionCapacitySummary(1,people);
  assert.equal(excess.remaining,0);assert.equal(excess.excess,1);assert.equal(excess.status,'over_capacity');
  assert.equal(receptionCapacitySummary(2,registrations('cancelled','cancelled','cancelled')).remaining,2);
});

test('legacy unknown state withholds a numeric remainder and still exposes known excess', () => {
  const result=receptionCapacitySummary(5,registrations('confirmed',null));
  assert.equal(result.status,'needs_review');assert.equal(result.remaining,null);assert.equal(result.counted,1);assert.equal(result.counts.unset,1);
  const missing=receptionCapacitySummary(2,[{}]);
  assert.equal(missing.status,'needs_review');assert.equal(missing.remaining,null);
  const excess=receptionCapacitySummary(0,registrations('pending',null));
  assert.equal(excess.status,'needs_review');assert.equal(excess.excess,1);assert.equal(excess.remaining,null);
  const unconfigured=receptionCapacitySummary(null,registrations('pending',null));
  assert.equal(unconfigured.status,'unconfigured');assert.equal(unconfigured.remaining,null);assert.equal(unconfigured.counts.unset,1);
});

test('zero capacity, empty registrations and safe integer capacities keep their distinct meanings', () => {
  assert.equal(receptionCapacitySummary(0,[]).status,'full');
  assert.equal(receptionCapacitySummary(0,registrations('cancelled')).remaining,0);
  assert.equal(receptionCapacitySummary(null,[]).status,'unconfigured');
  assert.equal(receptionCapacitySummary(3,[]).remaining,3);
  assert.equal(receptionCapacitySummary(Number.MAX_SAFE_INTEGER,registrations('pending','confirmed')).remaining,Number.MAX_SAFE_INTEGER-2);
  for(const capacity of [-1,0.5,'3',Number.MAX_SAFE_INTEGER+1])assert.throws(()=>receptionCapacitySummary(capacity,[]));
  assert.throws(()=>receptionCapacitySummary(3,registrations('paid')));
});

test('reference calculation ignores payment, attendance and dates and never modifies registration objects', () => {
  const people=Object.freeze([
    Object.freeze({reception_status:'pending',payment_status:'unpaid',paid_amount:null,attended:false,dates:['2027-01-01','2027-02-01']}),
    Object.freeze({reception_status:'cancelled',payment_status:'paid',paid_amount:8800,attended:true}),
    Object.freeze({reception_status:null,payment_status:'paid',paid_amount:8800,attended:true}),
  ]);
  const before=JSON.stringify(people);
  const result=receptionCapacitySummary(3,people);
  assert.equal(result.counted,1);assert.equal(result.remaining,null);assert.equal(result.counts.unset,1);
  assert.equal(JSON.stringify(people),before);
});

test('event capacity is optional, independent of venue capacity, and preserved by old clients for every type', () => inDatabase(`
  for(const event_type of ['BASIC_COURSE','LECTURE','SEMINAR','OTHER']) {
    const event=createSeminar({...input,event_type});
    assert.equal(event.capacity,null);
    assert.equal(updateSeminar(event.id,{capacity:3}).capacity,3);
    assert.equal(updateSeminar(event.id,{notes:'以前のクライアント'}).capacity,3);
    assert.equal(updateSeminar(event.id,{capacity:0}).capacity,0);
    assert.equal(updateSeminar(event.id,{capacity:null}).capacity,null);
    assert.equal(createSeminar({...input,event_type,capacity:20}).capacity,20);
  }
  const venue=db.prepare("INSERT INTO venues(name,capacity) VALUES('架空の収容人数',50)").run();
  const event=createSeminar({...input,venue_id:Number(venue.lastInsertRowid)});
  assert.equal(event.capacity,null);
`));

test('reducing capacity retains records and blocks additional registrations without changing issued receipts', () => inDatabase(`
  const event=createSeminar({...input,capacity:1}),p=createParticipant({...person,seminar_id:event.id},1);
  const receipt=createReceiptStore(db).issue(event.id,p.id,1).receipt;
  const participants=db.prepare('SELECT * FROM participants').all();
  const history=db.prepare('SELECT * FROM participant_payment_history ORDER BY id').all();
  updateSeminar(event.id,{capacity:0});
  assert.deepEqual(db.prepare('SELECT * FROM participants').all(),participants);
  assert.deepEqual(db.prepare('SELECT * FROM participant_payment_history ORDER BY id').all(),history);
  assert.deepEqual(createReceiptStore(db).get(event.id,p.id),receipt);
  assert.equal(receipt.amount,8800);
  assert.throws(()=>createParticipant({...person,seminar_id:event.id,name:'架空未入金',payment_status:'unpaid',paid_amount:null},1),error=>error.status===409);
  assert.equal(getParticipantsBySeminar(event.id).length,1);
  assert.equal(getSeminarById(event.id).capacity,0);
`));

test('invalid capacities fail before event changes and database constraints guard direct writes', () => inDatabase(`
  const event=createSeminar({...input,capacity:10});
  for(const capacity of [-1,0.5,'10',true,{},Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>createSeminar({...input,capacity}));
    assert.throws(()=>updateSeminar(event.id,{name:'変更させない',capacity}));
    assert.deepEqual(getSeminarById(event.id),event);
  }
  for(const capacity of [-1,0.5,Number.MAX_SAFE_INTEGER+1]) assert.throws(()=>db.prepare('UPDATE seminars SET capacity=? WHERE id=?').run(capacity,event.id),/CHECK/);
`));

test('capacity-only saving retains legacy speakers and every other business record; unchanged saves do not write', () => inDatabase(`
  const event=createSeminar({...input,lecturer_role:'SOCIETY_LECTURER',lecturer_name:'【架空】名簿未連携の講師',assistant_members:['【架空】サポート']});
  const p=createParticipant({...person,seminar_id:event.id},1);
  createReceiptStore(db).issue(event.id,p.id,1);
  const beforeEvent=db.prepare('SELECT * FROM seminars WHERE id=?').get(event.id);
  const snapshot=()=>Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('seminars','calendar_dirty_events') ORDER BY name").all().map(({name})=>[name,db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"').all()]));
  const before=snapshot();
  assert.deepEqual(saveEventCapacity(db,event.id,3),{capacity:3});
  const {capacity,updated_at,...afterFields}=db.prepare('SELECT * FROM seminars WHERE id=?').get(event.id);
  const {capacity:oldCapacity,updated_at:oldUpdated,...beforeFields}=beforeEvent;
  assert.deepEqual(afterFields,beforeFields);
  assert.deepEqual(snapshot(),before);
  const changes=db.prepare('SELECT total_changes() n').get().n;
  assert.deepEqual(saveEventCapacity(db,event.id,3),{capacity:3});
  assert.equal(db.prepare('SELECT total_changes() n').get().n,changes);
  for(const value of [-1,0.5,'3',undefined])assert.throws(()=>saveEventCapacity(db,event.id,value));
  assert.throws(()=>saveEventCapacity(db,event.id+999,3),{status:404});
`));

test('capacity column migration preserves every legacy row, receipt, audit and sequence and is repeatable', () => inDatabase(`
  const event=createSeminar(input),p=createParticipant({...person,seminar_id:event.id},1);
  createReceiptStore(db).issue(event.id,p.id,1);
  db.exec('ALTER TABLE seminars DROP COLUMN capacity');
  const snapshot=database=>Object.fromEntries(database.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(({name})=>[name,database.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"').all()]));
  const before=snapshot(db);
  db.close();
  const {execFileSync}=await import('node:child_process');
  const source="const {getDb}=await import("+JSON.stringify(${JSON.stringify(dbUrl)})+");const db=getDb();const snapshot="+snapshot.toString()+";console.log(JSON.stringify(snapshot(db)));db.close()";
  const read=()=>JSON.parse(execFileSync(process.execPath,['--input-type=module','--eval',source],{env:process.env,encoding:'utf8'}));
  const after=read();
  assert(after.seminars.every(row=>row.capacity===null));
  assert.deepEqual({...after,seminars:after.seminars.map(({capacity,...row})=>row)},before);
  assert.deepEqual(read(),after);
`));
