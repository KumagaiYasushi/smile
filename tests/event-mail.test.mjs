import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import {createEventMailStore} from '../lib/event-mail.ts';
import {emptyEventMail,eventMailTemplate,eventMailCopyText,parseEventMailFields} from '../types/event-mail.ts';
const input=(extra={})=>({...emptyEventMail('MATERIALS'),recipient_id:1,recipient_name:'架空の入金済み参加者',to:'paid@example.invalid',subject:'配布資料のご案内',body:'保存する文面',...extra});
function fixture(){const db=new Database(':memory:');db.pragma('foreign_keys=ON');db.exec(`
 CREATE TABLE seminars(id INTEGER PRIMARY KEY,name TEXT,dates TEXT,venue TEXT);INSERT INTO seminars VALUES(1,'架空イベント','["2027-06-01"]','架空会場'),(2,'別イベント','[]','');
 CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER);INSERT INTO auth_users VALUES(1,1),(2,1),(3,0);
 CREATE TABLE participants(id INTEGER PRIMARY KEY,seminar_id INTEGER,name TEXT,email TEXT,payment_status TEXT,paid_amount INTEGER);
 INSERT INTO participants VALUES(1,1,'架空の入金済み参加者','paid@example.invalid','paid',8800),(2,1,'架空のキャンセル','cancel@example.invalid','paid',5000),(3,1,'架空の待機者','wait@example.invalid','paid',5000),(4,1,'架空の未入金','unpaid@example.invalid','unpaid',NULL),(5,2,'別イベント参加者','other@example.invalid','paid',5000);
 CREATE TABLE participant_reception(participant_id INTEGER,seminar_id INTEGER,status TEXT);INSERT INTO participant_reception VALUES(1,1,'confirmed'),(2,1,'cancelled'),(3,1,'waitlisted'),(4,1,'confirmed');
 CREATE TABLE participant_receipts(id INTEGER,participant_id INTEGER,seminar_id INTEGER,amount INTEGER);INSERT INTO participant_receipts VALUES(1,1,1,8800);
 CREATE TABLE society_members(id INTEGER PRIMARY KEY,name TEXT,role TEXT,active INTEGER);INSERT INTO society_members VALUES(1,'架空の研究会メンバー','SOCIETY_SUPPORT',1),(2,'利用停止のメンバー','SOCIETY_LECTURER',0);
 CREATE TABLE participant_mail_settings(seminar_id INTEGER,enabled INTEGER);INSERT INTO participant_mail_settings VALUES(1,1);
 CREATE TABLE participant_mail_outbox(id INTEGER,phase TEXT);INSERT INTO participant_mail_outbox VALUES(1,'QUEUED');
 CREATE TABLE outbound_mail_history(id INTEGER,phase TEXT,pdf BLOB);INSERT INTO outbound_mail_history VALUES(1,'SENT',X'25504446');
 CREATE TABLE event_tasks(id INTEGER,title TEXT);INSERT INTO event_tasks VALUES(1,'停止中の旧タスク');`);
 const tables=['seminars','auth_users','participants','participant_reception','participant_receipts','society_members','participant_mail_settings','participant_mail_outbox','outbound_mail_history','event_tasks'];const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));const store=createEventMailStore(db);return{db,store,snapshot};}
test('mail hub candidates are event-scoped paid participants except cancellations/waitlist, plus active members, without modifying mail or financial data',()=>{const f=fixture();try{const before=f.snapshot(),hub=f.store.hub(1,1,['架空講師','架空講師']);assert.deepEqual(hub.people.filter(p=>p.eligible).map(p=>p.id),[1]);assert.deepEqual(hub.members.map(p=>p.id),[1]);assert.deepEqual(hub.lecturers,['架空講師']);assert.equal(hub.automatic_enabled,true);assert.equal(hub.people[0].receipt,true);assert.ok(!hub.people.some(p=>p.id===5));assert.deepEqual(f.snapshot(),before);}finally{f.db.close();}});
test('draft creation/update/idempotence/conflicts/deletion stay private to actor and event, and preserve all existing records',()=>{const f=fixture();try{const before=f.snapshot();let saved=f.store.save(1,1,input());assert.equal(saved.version,1);assert.equal(f.store.hub(1,2).drafts.length,0);for(const [event,actor] of [[2,1],[1,2]])assert.throws(()=>f.store.read(event,actor,saved.id),{status:404});assert.throws(()=>f.store.read(1,3,saved.id),{status:403});assert.throws(()=>f.store.hub(999,1),{status:404});const again=f.store.save(1,1,{...input(),version:saved.version},saved.id);assert.equal(again.version,saved.version);saved=f.store.save(1,1,{...input({body:'編集後の下書き'}),version:saved.version},saved.id);assert.equal(saved.version,2);assert.throws(()=>f.store.save(1,1,{...input(),version:1},saved.id),{status:409});assert.throws(()=>f.store.remove(1,2,saved.id,2),{status:404});f.store.remove(1,1,saved.id,2);assert.equal(f.store.hub(1,1).drafts.length,0);assert.deepEqual(f.snapshot(),before);}finally{f.db.close();}});
test('materials recipient checks are repeated at save, including changed payment/reception, wrong event and inactive members',()=>{const f=fixture();try{for(const id of [2,3,4,5,999])assert.throws(()=>f.store.save(1,1,input({recipient_id:id})),{status:409});const saved=f.store.save(1,1,input());f.db.prepare("UPDATE participants SET payment_status='unpaid' WHERE id=1").run();assert.throws(()=>f.store.save(1,1,{...input(),version:1},saved.id),{status:409});assert.equal(f.store.read(1,1,saved.id).version,1);const member=f.store.save(1,1,input({recipient_type:'member',recipient_id:1,to:'',recipient_name:'架空の研究会メンバー'}));assert.equal(member.to,'');assert.throws(()=>f.store.save(1,1,input({recipient_type:'member',recipient_id:2})),{status:409});}finally{f.db.close();}});
test('purpose/fields/single-recipient/URL/header validation rejects sending actions and permits incomplete drafts',()=>{assert.equal(parseEventMailFields(emptyEventMail('LECTURER')).to,'');for(const bad of [{purpose:'__proto__'},{to:'a@example.invalid,b@example.invalid'},{to:'a@example.invalid\nBcc:b@example.invalid'},{subject:'hi\r\nBcc:x'},{reference_url:'javascript:alert(1)'},{reference_url:'https://user:password@example.invalid/'},{recipient_id:-1},{recipient_type:'manual'},{action:'send'},{paid_amount:1},{body:'a'.repeat(20001)}])assert.throws(()=>parseEventMailFields({...input(),...bad}),{status:400});const event={name:'架空イベント',dates:['2027-06-01'],venue:'架空会場'},draft=input({reference_url:'https://example.invalid/materials'}),text=eventMailTemplate(event,draft);assert.ok(text.body.includes(draft.reference_url));assert.ok(text.body.includes(draft.recipient_name));assert.ok(!text.body.includes('入金を確認しました'));assert.ok(eventMailCopyText({...draft,...text}).includes(draft.reference_url));});

test('group drafts keep a snapshot of eligible paid people or active society members without touching originals or single drafts',()=>{
 const f=fixture();try{
  const before=f.snapshot(),single=f.store.save(1,1,input());
  const group=input({recipient_id:null,recipient_name:'参加者の皆様',to:'',recipients:[{id:1,name:'架空の入金済み参加者',to:'paid@example.invalid'}]});
  let saved=f.store.save(1,1,group);assert.deepEqual(saved.recipients,group.recipients);assert.equal(f.store.hub(1,2).drafts.length,0);
  assert.equal(f.store.save(1,1,{...group,version:1},saved.id).version,1);
  saved=f.store.save(1,1,{...group,body:'全員宛の共通本文',version:1},saved.id);assert.equal(saved.version,2);
  assert.throws(()=>f.store.save(1,1,{...group,version:1},saved.id),{status:409});
  assert.deepEqual(f.store.read(1,1,single.id),single);
  const member=f.store.save(1,1,input({recipient_type:'member',recipient_id:null,recipient_name:'研究会メンバーの皆様',to:'',recipients:[{id:1,name:'架空の研究会メンバー',to:''}]}));assert.equal(member.recipients[0].to,'');
  assert.equal(f.store.hub(1,1).drafts.length,3);assert.deepEqual(f.snapshot(),before);
  const text=eventMailCopyText({...group,body:'共通本文'});assert.ok(!text.includes('paid@example.invalid'));assert.ok(text.includes('共通本文'));
  assert.ok(eventMailTemplate({name:'架空イベント',dates:[],venue:''},group).body.startsWith('参加者の皆様\n'));
 }finally{f.db.close();}
});
test('group save revalidates every recipient and transactionally rejects unpaid, cancelled, waitlisted, other events and inactive members',()=>{
 const f=fixture();try{
  const draft=(ids,type='participant')=>input({recipient_type:type,recipient_id:null,to:'',recipients:ids.map(id=>({id,name:'架空',to:''}))});
  for(const id of [2,3,4,5,999])assert.throws(()=>f.store.save(1,1,draft([1,id])),{status:409});
  assert.equal(f.store.hub(1,1).drafts.length,0);
  const saved=f.store.save(1,1,draft([1]));f.db.prepare("UPDATE participant_reception SET status='cancelled' WHERE participant_id=1").run();
  assert.throws(()=>f.store.save(1,1,{...draft([1]),version:1},saved.id),{status:409});assert.equal(f.store.read(1,1,saved.id).version,1);
  assert.throws(()=>f.store.save(1,1,draft([1,2],'member')),{status:409});
  const member=f.store.save(1,1,draft([1],'member'));f.db.prepare('UPDATE society_members SET active=0 WHERE id=1').run();assert.throws(()=>f.store.save(1,1,{...draft([1],'member'),version:1},member.id),{status:409});
 }finally{f.db.close();}
});
test('group parser validates bounded structured recipients while summaries surface empty, invalid and duplicate emails',async()=>{
 const {eventMailRecipientSummary}=await import('../types/event-mail.ts');
 const group=input({recipient_id:null,to:'',recipients:[{id:1,name:'架空',to:''}]});assert.equal(parseEventMailFields(group).recipients.length,1);
 for(const patch of [{purpose:'LECTURER'},{recipient_type:'manual'},{recipient_id:1},{to:'someone@example.invalid'},{recipients:null},{recipients:[group.recipients[0],group.recipients[0]]},{recipients:[{id:2,name:'架空\nBcc:x',to:''}]},{recipients:[{id:2,name:'架空',to:'a@example.invalid,b@example.invalid'}]},{recipients:[{id:2,name:'架空',to:'',action:'send'}]},{recipients:Array.from({length:5001},(_,i)=>({id:i+1,name:'架空',to:''}))}])assert.throws(()=>parseEventMailFields({...group,...patch}),{status:400});
 assert.deepEqual(eventMailRecipientSummary([{id:1,name:'a',to:'same@example.invalid'},{id:2,name:'b',to:' SAME@example.invalid '},{id:3,name:'c',to:''},{id:4,name:'d',to:'broken'}]),{selected:4,missing:1,invalid:1,unique:1,duplicates:1});
});

test('preflight uses saved IDs and live status and leaves all rows intact',()=>{
 const {db,store,snapshot}=fixture();
 try {
   const people=[{id:1,name:'架空A',to:''},{id:4,name:'架空B',to:''}];
   db.exec("UPDATE participants SET payment_status='paid' WHERE id=4");
   const group=store.save(1,1,input({recipient_id:null,to:'',recipients:people}));
   const member=store.save(1,1,input({recipient_type:'member'}));
   const check=()=>store.preflight(1,1,group.id);
   assert.deepEqual(check(),{version:1,checked:2,issues:[]});
   db.exec("UPDATE participants SET payment_status='unpaid' WHERE id=1; UPDATE participant_reception SET status='cancelled' WHERE participant_id=1; UPDATE participant_reception SET status='waitlisted' WHERE participant_id=4; UPDATE participant_reception SET status='confirmed' WHERE participant_id=2; UPDATE society_members SET active=0 WHERE id=1");
   const before=snapshot();
   assert.deepEqual(check().issues,[
     {id:1,name:'架空A',reasons:['入金済みではありません','受付がキャンセル済みです']},
     {id:4,name:'架空B',reasons:['キャンセル待ちです']}
   ]);
   assert.match(store.preflight(1,1,member.id).issues[0].reasons[0],/利用が停止/);
   assert.throws(()=>store.preflight(1,2,group.id),{status:404});
   assert.throws(()=>store.preflight(2,1,group.id),{status:404});
   assert.deepEqual(snapshot(),before);
   assert.deepEqual(store.read(1,1,group.id),group);
 } finally {db.close();}
});
