import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import Database from 'better-sqlite3';
import {createReceiptStore,initReceiptSchema} from '../lib/receipts.ts';
import {createReceiptNameStore} from '../lib/receipt-addressee.ts';
import {parseReceiptNameChange,parseReceiptRevision,receiptPdfFilename} from '../types/receipt-addressee.ts';
import {renderReceiptPdf} from '../lib/receipt-pdf.ts';

function fixture(){
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY,name TEXT);CREATE TABLE participants(id INTEGER PRIMARY KEY,seminar_id INTEGER,name TEXT,paid_amount INTEGER,receipt_name TEXT);
    CREATE TABLE auth_users(id INTEGER PRIMARY KEY,email TEXT,active INTEGER);
    CREATE TABLE participant_mail_outbox(id INTEGER PRIMARY KEY,participant_id INTEGER,phase TEXT);
    CREATE TABLE outbound_mail_history(id INTEGER PRIMARY KEY,attachment_pdf BLOB);
    INSERT INTO seminars VALUES(1,'架空イベント'),(2,'別の架空イベント');
    INSERT INTO participants VALUES(1,1,'架空参加者A',8800,'発行時の宛名'),(2,2,'架空参加者B',5000,'別の宛名');
    INSERT INTO auth_users VALUES(1,'review@example.invalid',1),(2,'inactive@example.invalid',0);
    INSERT INTO participant_mail_outbox VALUES(1,1,'SENT');INSERT INTO outbound_mail_history VALUES(1,X'255044462D6F726967696E616C');`);
  initReceiptSchema(db);
  const insert=db.prepare(`INSERT INTO participant_receipts(seminar_id,participant_id,receipt_number,participant_name,participant_role,event_name,event_dates_json,venue,lecturer_name,amount,issue_date,actor_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  insert.run(1,1,'MAC-REVIEW-1','発行時の宛名','dentist','架空イベント','["2027-01-01"]','架空会場','架空講師',8800,'2026-12-02',1);
  insert.run(2,2,'OTHER-1','別の宛名','other','別の架空イベント','[]','','',5000,'2026-12-02',1);
  const original=createReceiptStore(db).get(1,1),other=createReceiptStore(db).get(2,2),store=createReceiptNameStore(db);
  const snapshot=()=>Object.fromEntries(['participants','participant_receipts','participant_payment_history','participant_mail_outbox','outbound_mail_history'].map(name=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]));
  return {db,original,other,store,snapshot};
}
test('addressee corrections are append-only; original receipts, financial rows and sent PDF blobs remain unchanged',()=>{
  const {db,original,store,snapshot}=fixture();try{
    const before=snapshot();assert.equal(store.history(original).current_revision,0);
    assert.deepEqual(store.save(original,{name:' 医療法人 架空会 御中 ',expected_revision:0},1),{revision:1,changed:true});
    const doc=store.document(original,1);assert.equal(doc.participant_name,'医療法人 架空会 御中');assert.equal(doc.addressee_correction.revision,1);
    const {participant_name,addressee_correction,...fixed}=doc;const {participant_name:oldName,...oldFixed}=original;assert.deepEqual(fixed,oldFixed);
    assert.equal(participant_name,'医療法人 架空会 御中');
    assert.equal(oldName,'発行時の宛名');assert.ok(addressee_correction.changed_at.endsWith('Z'));
    assert.deepEqual(store.document(original,0),original);assert.deepEqual(createReceiptStore(db).get(1,1),original);assert.deepEqual(snapshot(),before);
    const row=store.history(original).items[0];assert.equal(row.before_name,'発行時の宛名');assert.equal(row.after_name,'医療法人 架空会 御中');assert.equal(row.actor.email,'review@example.invalid');
  }finally{db.close();}
});
test('same-value saves do not create a version; stale concurrent edits are rejected before any changes',()=>{
  const {db,original,store}=fixture();try{
    assert.deepEqual(store.save(original,{name:original.participant_name,expected_revision:0},1),{revision:0,changed:false});
    store.save(original,{name:'新しい宛名',expected_revision:0},1);
    const before=db.prepare('SELECT * FROM participant_receipt_name_revisions').all();
    assert.deepEqual(store.save(original,{name:' 新しい宛名 ',expected_revision:1},1),{revision:1,changed:false});
    assert.throws(()=>store.save(original,{name:'競合する宛名',expected_revision:0},1),{status:409});
    assert.deepEqual(db.prepare('SELECT * FROM participant_receipt_name_revisions').all(),before);
    store.save(original,{name:original.participant_name,expected_revision:1},1);
    assert.deepEqual(store.history(original).items.map(row=>row.revision),[2,1]);assert.equal(store.history(original).current_name,original.participant_name);
  }finally{db.close();}
});
test('receipt/event/participant scope is checked and revisions never cross between receipts',()=>{
  const {db,original,other,store}=fixture();try{
    store.save(original,{name:'Aの訂正',expected_revision:0},1);store.save(other,{name:'Bの訂正',expected_revision:0},1);
    assert.equal(store.document(original,1).participant_name,'Aの訂正');assert.equal(store.document(other,1).participant_name,'Bの訂正');
    const mismatched={...original,seminar_id:2};
    assert.throws(()=>store.document(mismatched,1),{status:404});assert.throws(()=>store.history(mismatched),{status:404});assert.throws(()=>store.save(mismatched,{name:'宛名',expected_revision:1},1),{status:404});
    assert.throws(()=>store.document(original,99),{status:404});assert.throws(()=>store.document(original,-1),{status:400});
  }finally{db.close();}
});
test('inactive or missing actors cannot edit; historical actors remain readable after account deactivation/deletion',()=>{
  const {db,original,store}=fixture();try{
    for(const actor of [2,999])assert.throws(()=>store.save(original,{name:'宛名',expected_revision:0},actor),{status:403});
    store.save(original,{name:'訂正先',expected_revision:0},1);db.prepare('UPDATE auth_users SET active=0 WHERE id=1').run();
    assert.equal(store.history(original).items[0].actor.email,'review@example.invalid');db.prepare('DELETE FROM auth_users WHERE id=1').run();
    assert.deepEqual(store.history(original).items[0].actor,{id:1,email:null});
  }finally{db.close();}
});
test('failed correction inserts roll back and cannot modify an original document or other records',()=>{
  const {db,original,store,snapshot}=fixture();try{
    const before=snapshot();db.exec("CREATE TRIGGER fail_revision AFTER INSERT ON participant_receipt_name_revisions BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
    assert.throws(()=>store.save(original,{name:'訂正先',expected_revision:0},1));
    assert.equal(store.history(original).current_revision,0);assert.deepEqual(snapshot(),before);
  }finally{db.close();}
});
test('correction history uses stable 50-row keyset pages and never writes while reading',()=>{
  const {db,original,store}=fixture();try{
    for(let revision=0;revision<123;revision++)store.save(original,{name:'架空の宛名 '+revision,expected_revision:revision},1);
    const changes=db.prepare('SELECT total_changes() n').get().n,first=store.history(original);
    assert.equal(first.items.length,50);assert.equal(first.next_before_revision,74);
    const second=store.history(original,first.next_before_revision),third=store.history(original,second.next_before_revision);
    assert.deepEqual([...first.items,...second.items,...third.items].map(row=>row.revision),Array.from({length:123},(_,i)=>123-i));
    assert.equal(third.next_before_revision,null);assert.equal(db.prepare('SELECT total_changes() n').get().n,changes);
  }finally{db.close();}
});
test('name and revision validation rejects field injection, blank/overlong names, controls and invalid cursors',()=>{
  assert.deepEqual(parseReceiptNameChange({name:' 架空会 御中 ',expected_revision:0}),{name:'架空会 御中',expected_revision:0});
  for(const value of [null,[],{name:'a'},{name:'a',expected_revision:0,amount:1},{name:'',expected_revision:0},{name:'　 ',expected_revision:0},{name:'a'.repeat(201),expected_revision:0},{name:'a\nb',expected_revision:0},{name:'a\u0000b',expected_revision:0},{name:'a\u2028b',expected_revision:0},{name:'a',expected_revision:-1},{name:'a',expected_revision:'0'}])assert.throws(()=>parseReceiptNameChange(value),{status:400});
  assert.equal(parseReceiptRevision('0'),0);assert.equal(parseReceiptRevision('3'),3);
  for(const value of [undefined,null,'','01','-1','1.5','9007199254740992',1,['1']])assert.throws(()=>parseReceiptRevision(value),{status:400});
  assert.throws(()=>parseReceiptRevision('0',false),{status:400});
  assert.equal(receiptPdfFilename('MAC-REVIEW-1',2),'receipt-MAC-REVIEW-1-name-v2.pdf');assert.ok(!/[\r\n"/]/.test(receiptPdfFilename('../危険\r\n番号"',1)));
});
test('PDF renders the selected addressee/version and keeps the original amount/date/number; honorifics do not duplicate',async()=>{
  const {db,original,store,snapshot}=fixture();try{
    const before=snapshot();store.save(original,{name:'医療法人 架空会 御中',expected_revision:0},1);
    const originalPdf=await renderReceiptPdf(store.document(original)),correctedPdf=await renderReceiptPdf(store.document(original,1));
    const extract=buffer=>execFileSync('pdftotext',['-layout','-','-'],{input:buffer,encoding:'utf8'}).replace(/\s+/g,'');
    const first=extract(originalPdf),second=extract(correctedPdf);
    assert.ok(first.includes('発行時の宛名'));assert.ok(!first.includes('宛名訂正'));
    for(const text of ['医療法人架空会御中','宛名訂正第1版','8,800','2026-12-02','MAC-REVIEW-1'])assert.ok(second.includes(text),text);
    assert.ok(!second.includes('御中様'));assert.deepEqual(snapshot(),before);
  }finally{db.close();}
});
