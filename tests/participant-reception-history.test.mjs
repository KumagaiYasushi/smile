import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import {parseReceptionHistoryCursor,readParticipantReceptionHistory} from '../lib/participant-reception-history.ts';
import {receptionHistoryLabel,receptionHistoryDate} from '../types/participant-reception-history.ts';

function fixture(){
  const db=new Database(':memory:');
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY);
    CREATE TABLE participants(id INTEGER PRIMARY KEY,seminar_id INTEGER,name TEXT,paid_amount INTEGER);
    CREATE TABLE auth_users(id INTEGER PRIMARY KEY,email TEXT,active INTEGER);
    CREATE TABLE participant_reception(participant_id INTEGER,status TEXT);
    CREATE TABLE participant_reception_history(participant_id INTEGER,seminar_id INTEGER,revision INTEGER,actor_id INTEGER,before_status TEXT,after_status TEXT,changed_at TEXT,PRIMARY KEY(participant_id,revision));
    CREATE TABLE participant_receipts(id INTEGER PRIMARY KEY,participant_id INTEGER,amount INTEGER);
    INSERT INTO seminars VALUES(1),(2);
    INSERT INTO participants VALUES(1,1,'架空の受付履歴確認',8800),(2,2,'別イベントの架空参加者',7);
    INSERT INTO auth_users VALUES(1,'operator@example.invalid',0);
    INSERT INTO participant_reception VALUES(1,'confirmed');
    INSERT INTO participant_receipts VALUES(1,1,8800);`);
  const insert=(revision,before='pending',after='confirmed',actor=1,event=1,person=1,time='2026-12-03T15:30:00.000Z')=>db.prepare('INSERT INTO participant_reception_history VALUES(?,?,?,?,?,?,?)').run(person,event,revision,actor,before,after,time);
  const snapshot=()=>Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(({name})=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()]));
  return {db,insert,snapshot};
}

test('reception history reads saved transitions in revision order without changing state, money, receipts or history',()=>{
  const {db,insert,snapshot}=fixture();try{
    insert(1,null,'pending',null);insert(2,'pending','cancelled',1);insert(3,'cancelled','waitlisted',999);insert(4,'waitlisted','confirmed');
    const before=snapshot(),changes=db.prepare('SELECT total_changes() n').get().n;
    const result=readParticipantReceptionHistory(db,1,1);
    assert.deepEqual(result.participant,{id:1,name:'架空の受付履歴確認'});
    assert.deepEqual(result.items.map(x=>[x.revision,x.before,x.after]),[[4,'waitlisted','confirmed'],[3,'cancelled','waitlisted'],[2,'pending','cancelled'],[1,null,'pending']]);
    assert.equal(result.items[0].actor.email,'operator@example.invalid'); // Inactive accounts are still historical actors.
    assert.deepEqual(result.items[1].actor,{id:999,email:null});
    assert.equal(result.items[3].actor,null);
    assert.equal(result.next_before_revision,null);
    assert.deepEqual(snapshot(),before);assert.equal(db.prepare('SELECT total_changes() n').get().n,changes);
  }finally{db.close();}
});
test('an old participant with no history stays empty instead of inferring an earlier state or actor',()=>{
  const {db,snapshot}=fixture();try{
    const before=snapshot();assert.deepEqual(readParticipantReceptionHistory(db,1,1),{participant:{id:1,name:'架空の受付履歴確認'},items:[],next_before_revision:null});
    assert.deepEqual(snapshot(),before);
  }finally{db.close();}
});
test('both participant and event are checked, and mismatched historical rows cannot leak into another event',()=>{
  const {db,insert}=fixture();try{
    insert(1);insert(2,'pending','cancelled',1,2,1);insert(1,null,'pending',1,2,2);
    assert.deepEqual(readParticipantReceptionHistory(db,1,1).items.map(x=>x.revision),[1]);
    for(const [event,person] of [[2,1],[1,2],[99,1],[1,999]])assert.throws(()=>readParticipantReceptionHistory(db,event,person),{status:404});
    db.prepare('DELETE FROM seminars WHERE id=1').run();assert.throws(()=>readParticipantReceptionHistory(db,1,1),{status:404});
  }finally{db.close();}
});
test('50-record keyset pages remain stable after newer records arrive, even with identical timestamps',()=>{
  const {db,insert}=fixture();try{
    for(let revision=1;revision<=123;revision++)insert(revision);
    const first=readParticipantReceptionHistory(db,1,1);assert.equal(first.items.length,50);assert.equal(first.next_before_revision,74);
    insert(124);const second=readParticipantReceptionHistory(db,1,1,first.next_before_revision);
    const third=readParticipantReceptionHistory(db,1,1,second.next_before_revision);
    assert.deepEqual([...first.items,...second.items,...third.items].map(x=>x.revision),Array.from({length:123},(_,i)=>123-i));
    assert.equal(third.next_before_revision,null);assert.equal(readParticipantReceptionHistory(db,1,1).items[0].revision,124);
  }finally{db.close();}
});
test('revision gaps are retained without inventing missing transitions, and account labels use current information',()=>{
  const {db,insert,snapshot}=fixture();try{
    insert(5,'pending','cancelled');insert(8,'waitlisted','confirmed');
    db.prepare('UPDATE auth_users SET email=? WHERE id=1').run('renamed@example.invalid');const before=snapshot();
    const result=readParticipantReceptionHistory(db,1,1);
    assert.deepEqual(result.items.map(x=>x.revision),[8,5]);assert.equal(result.items[0].actor.email,'renamed@example.invalid');assert.deepEqual(snapshot(),before);
  }finally{db.close();}
});
test('unreadable statuses and dates stay unavailable and never expose raw invalid text',()=>{
  const {db,insert,snapshot}=fixture();try{
    insert(1,'PRIVATE_SENTINEL','PRIVATE_SENTINEL',null,1,1,'PRIVATE_SENTINEL');
    insert(2,null,'pending',null,1,1,null);const before=snapshot();
    const result=readParticipantReceptionHistory(db,1,1);
    assert.equal(result.items[0].occurred_at,null);
    assert.deepEqual([result.items[1].before,result.items[1].after,result.items[1].occurred_at],[null,null,null]);
    assert.ok(result.items.every(x=>x.details_unavailable));assert.ok(!JSON.stringify(result).includes('PRIVATE_SENTINEL'));assert.deepEqual(snapshot(),before);
  }finally{db.close();}
});
test('invalid cursors are rejected, and labels and Japan time preserve missing information',()=>{
  for(const v of [null,undefined])assert.equal(parseReceptionHistoryCursor(v),null);
  assert.equal(parseReceptionHistoryCursor('50'),50);
  for(const v of ['',0,1,'0','-1','1.5','1 OR 1=1',['2'],'9007199254740992'])assert.throws(()=>parseReceptionHistoryCursor(v),{status:400});
  const {db}=fixture();try{for(const v of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>readParticipantReceptionHistory(db,1,1,v),{status:400});}finally{db.close();}
  assert.equal(receptionHistoryLabel(null),'記録なし');
  for(const [s,label] of [['pending','受付確認待ち'],['confirmed','受付確定'],['cancelled','キャンセル'],['waitlisted','キャンセル待ち']])assert.equal(receptionHistoryLabel(s),label);
  assert.equal(receptionHistoryDate(null),'日時の記録なし');assert.equal(receptionHistoryDate('invalid'),'日時の記録なし');
  assert.match(receptionHistoryDate('2026-12-03T15:30:00.000Z'),/^2026\/12\/04 00:30:00$/);
});
