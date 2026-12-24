import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readEventStatuses} from '../lib/event-status.ts';
import {receptionCapacitySummary,receptionCapacitySummaryFromCounts} from '../types/event-capacity.ts';
import {emptyEventStatusFilters,filterEventStatuses,sortEventStatuses} from '../types/event-status.ts';
const directory=mkdtempSync(join(tmpdir(),'smile-event-status-'));process.env.SMILE_DATA_DIR=directory;
const {getDb,createSeminar,createParticipant,getParticipantsBySeminar}=await import('../lib/db.ts');
const db=getDb();db.exec("CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER,email TEXT);INSERT INTO auth_users VALUES(1,1,'status@example.invalid')");
after(()=>{db.close();rmSync(directory,{recursive:true,force:true});});
function event(name,dates=[]){return createSeminar({name,event_type:'SEMINAR',occurrence_type:'MULTIPLE',dates,event_times:{},content:'',lecturer_name:'',assistant_members:[],fee_dental_hygienist:8000,fee_dentist:8000,fee_other:0,target_participants:'',venue:'',venue_fee:0,sns_announcement:'',notes:''},1);}
function person(e,state,paid=false){const p=createParticipant({seminar_id:e.id,name:'架空 '+state,email:'private@example.invalid',phone:'090-0000-0000',payment_status:paid?'paid':'unpaid',payment_method:'bank_transfer',paid_amount:paid?8800:null},1);if(state===null)db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(p.id);else db.prepare('UPDATE participant_reception SET status=? WHERE participant_id=?').run(state,p.id);return p;}
function snapshot(){return db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(({name})=>[name,db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all()]);}
test('aggregate status matches roster counts for mixed states, multiple dates and empty/zero/unconfigured events; reads are inert',()=>{
  const a=event('混在',['2027-06-01','2027-06-08']);person(a,'pending');person(a,'confirmed',true);person(a,'waitlisted');person(a,'cancelled');person(a,null,true);db.prepare('UPDATE seminars SET capacity=3 WHERE id=?').run(a.id);
  const empty=event('0人');const zero=event('定員0');db.prepare('UPDATE seminars SET capacity=0 WHERE id=?').run(zero.id);
  const over=event('超過');person(over,'pending');person(over,'confirmed');db.prepare('UPDATE seminars SET capacity=1 WHERE id=?').run(over.id);
  const before=snapshot(),changes=db.prepare('SELECT total_changes() n').get().n,data=readEventStatuses(db);assert.deepEqual(snapshot(),before);assert.equal(db.prepare('SELECT total_changes() n').get().n,changes);
  for(const row of data.events){const roster=getParticipantsBySeminar(row.id);assert.equal(row.registrations,roster.length);assert.equal(row.unpaid,roster.filter(p=>p.payment_status==='unpaid').length);assert.deepEqual(row.seats,receptionCapacitySummary(row.capacity,roster));}
  const mixed=data.events.find(e=>e.id===a.id);assert.equal(mixed.registrations,5);assert.equal(mixed.unpaid,3);assert.equal(mixed.paid,2);assert.equal(mixed.seats.counts.waitlisted,1);assert.equal(mixed.seats.remaining,null);assert.equal(mixed.seats.status,'needs_review');
  assert.equal(data.events.find(e=>e.id===empty.id).seats.status,'unconfigured');assert.equal(data.events.find(e=>e.id===zero.id).seats.remaining,0);assert.equal(data.events.find(e=>e.id===over.id).seats.excess,1);
  assert.ok(!JSON.stringify(data).includes('private@example.invalid'));assert.ok(!JSON.stringify(data).includes('090-0000-0000'));assert.ok(!JSON.stringify(data).includes('8800'));
});
test('count-based shared remainder agrees across every small combination of status counts and preserves its arguments',()=>{
  for(const capacity of [null,0,1,3,10])for(let pending=0;pending<3;pending++)for(let confirmed=0;confirmed<3;confirmed++)for(let unset=0;unset<2;unset++){
    const counts=Object.freeze({pending,confirmed,unset,cancelled:2,waitlisted:1}),people=Object.entries(counts).flatMap(([status,n])=>Array.from({length:n},()=>({reception_status:status==='unset'?null:status})));
    assert.deepEqual(receptionCapacitySummaryFromCounts(capacity,counts),receptionCapacitySummary(capacity,people));
  }
  assert.throws(()=>receptionCapacitySummaryFromCounts(3,{pending:-1,confirmed:0,unset:0,cancelled:0,waitlisted:0}));
});
test('date/name/type filters intersect, spanning courses remain upcoming, and display sorting never changes input',()=>{
  const base={capacity:null,registrations:0,unpaid:0,paid:0,seats:receptionCapacitySummary(null,[]),event_type:'SEMINAR'};
  const events=[{...base,id:1,name:'ＡＢＣ セミナー',dates:['2026-01-01','2027-01-01']},{...base,id:2,name:'ABC 過去',dates:['2026-11-01']},{...base,id:3,name:'未定',dates:[]},{...base,id:4,name:'別種別',dates:['2026-12-06'],event_type:'LECTURE'}],today='2026-12-06',original=structuredClone(events);
  assert.equal(filterEventStatuses(events,emptyEventStatusFilters(),today).length,4);
  assert.deepEqual(filterEventStatuses(events,{search:'abc',event_type:'SEMINAR',period:'UPCOMING'},today).map(e=>e.id),[1]);
  assert.deepEqual(filterEventStatuses(events,{...emptyEventStatusFilters(),period:'PAST'},today).map(e=>e.id),[2]);
  assert.deepEqual(filterEventStatuses(events,{...emptyEventStatusFilters(),period:'UNDATED'},today).map(e=>e.id),[3]);
  assert.deepEqual(sortEventStatuses(events,today).map(e=>e.id),[4,1,3,2]);assert.deepEqual(events,original);
});
