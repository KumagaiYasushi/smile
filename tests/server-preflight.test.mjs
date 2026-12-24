import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, copyFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { runServerPreflight } from '../lib/server-preflight.ts';
function fixture() {
  const root=mkdtempSync(join(tmpdir(),'smile-preflight-test-')),source=join(root,'data/verification'),key=randomBytes(32).toString('hex');mkdirSync(source,{recursive:true});
  writeFileSync(join(source,'runtime.json'),JSON.stringify({mfa_key:key}));writeFileSync(join(source,'verification.json'),JSON.stringify({kind:'smile-verification',version:1}));
  const db=new Database(join(source,'seminars.db'));db.pragma('journal_mode=WAL');db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT);INSERT INTO seminars VALUES(1,'Private event marker');
    CREATE TABLE participants(id INTEGER PRIMARY KEY,seminar_id INTEGER REFERENCES seminars(id),name TEXT,amount_due INTEGER,paid_amount INTEGER,payment_status TEXT);
    INSERT INTO participants VALUES(1,1,'Private participant marker',8000,8800,'paid'),(2,1,'Other private marker',8000,NULL,'unpaid');
    CREATE TABLE participant_receipts(id INTEGER PRIMARY KEY,participant_id INTEGER REFERENCES participants(id),receipt_number TEXT,amount INTEGER,issue_date TEXT);
    INSERT INTO participant_receipts VALUES(1,1,'MAC-REVIEW-1',8800,'2026-12-02');
    CREATE TABLE participant_receipt_name_revisions(receipt_id INTEGER REFERENCES participant_receipts(id),revision INTEGER,before_name TEXT,after_name TEXT,PRIMARY KEY(receipt_id,revision)) WITHOUT ROWID;
    INSERT INTO participant_receipt_name_revisions VALUES(1,1,'Private receipt marker','Private corrected marker');
    CREATE TABLE auth_users(id INTEGER PRIMARY KEY,password_hash TEXT,mfa_secret BLOB);INSERT INTO auth_users VALUES(1,'Private password marker',X'112233');
    CREATE TABLE history(id INTEGER,before_json TEXT,after_json TEXT);INSERT INTO history VALUES(1,'{"status":"pending"}','{"status":"confirmed"}');
    CREATE TABLE outbound_mail_history(id INTEGER,attachment_pdf BLOB);INSERT INTO outbound_mail_history VALUES(1,X'255044462D747273742D626C6F62');
    CREATE VIEW old_receipts AS SELECT * FROM participant_receipts;
    CREATE TRIGGER keep_issued BEFORE UPDATE ON participant_receipts BEGIN SELECT RAISE(ABORT,'keep snapshot');END;`);
  const bytes=()=>Object.fromEntries(readdirSync(source).map(name=>[name,createHash('sha256').update(readFileSync(join(source,name))).digest('hex')]));
  return {root,source,key,db,bytes,close(){db.close();rmSync(root,{recursive:true,force:true});}};
}
test('local server rehearsal preserves committed WAL data, all rows/BLOBs/corrections/schema/key and original source bytes',async()=>{
  const f=fixture();try{
    assert.ok(readFileSync(join(f.source,'seminars.db-wal')).length>0);const before=f.bytes(),result=await runServerPreflight(f.source);
    assert.deepEqual(result.counts,{events:1,participants:2,receipts:1,receipt_revisions:1,accounts:1});assert.equal(result.paid_total,'8800');assert.equal(result.records_match,true);assert.equal(result.source_unchanged,true);assert.ok(result.tables>=8);
    assert.deepEqual(f.bytes(),before);const text=JSON.stringify(result);for(const secret of [f.key,'Private event marker','Private participant marker','Private password marker','Private corrected marker','MAC-REVIEW-1'])assert.ok(!text.includes(secret));
    assert.equal(f.db.prepare('SELECT amount FROM participant_receipts').get().amount,8800);assert.equal(f.db.prepare('SELECT after_name FROM participant_receipt_name_revisions').get().after_name,'Private corrected marker');
  }finally{f.close();}
});
test('source changes during rehearsal are detected without undoing another writer or overwriting data',async()=>{
  const f=fixture(),backup=Database.prototype.backup;try{
    Database.prototype.backup=function(...args){return backup.apply(this,args).then(result=>{f.db.prepare('UPDATE participants SET paid_amount=9000 WHERE id=1').run();return result;});};
    await assert.rejects(runServerPreflight(f.source),/元のデータが変わりました/);assert.equal(f.db.prepare('SELECT paid_amount FROM participants WHERE id=1').get().paid_amount,9000);
  }finally{Database.prototype.backup=backup;f.close();}
});
test('missing settings, wrong key formats, journals, broken DB, unmarked data and links fail without revealing values',async()=>{
  for(const kind of ['missing','key','journal','broken','marker','link']){
    const f=fixture();try{
      if(kind==='missing')rmSync(join(f.source,'runtime.json'));
      if(kind==='key')writeFileSync(join(f.source,'runtime.json'),JSON.stringify({mfa_key:'PRIVATE-INVALID-KEY'}));
      if(kind==='journal')writeFileSync(join(f.source,'seminars.db-journal'),'unfinished');
      if(kind==='broken'){f.db.pragma('wal_checkpoint(TRUNCATE)');writeFileSync(join(f.source,'seminars.db'),'PRIVATE-BROKEN-DATA');}
      if(kind==='marker')writeFileSync(join(f.source,'verification.json'),'{}');
      if(kind==='link'){rmSync(join(f.source,'runtime.json'));symlinkSync(join(f.source,'verification.json'),join(f.source,'runtime.json'));}
      await assert.rejects(runServerPreflight(f.source),error=>{assert.ok(!error.message.includes(f.key));assert.ok(!error.message.includes('PRIVATE-INVALID-KEY'));assert.ok(!error.message.includes('PRIVATE-BROKEN-DATA'));return true;});
    }finally{f.close();}
  }
});
test('CLI inspects only the marked local source, masks secrets and requires a stopped review server',()=>{
  const f=fixture();try{
    for(const dir of ['scripts','lib','bin'])mkdirSync(join(f.root,dir));
    copyFileSync('scripts/server-preflight.mjs',join(f.root,'scripts/server-preflight.mjs'));copyFileSync('lib/server-preflight.ts',join(f.root,'lib/server-preflight.ts'));symlinkSync(join(process.cwd(),'node_modules'),join(f.root,'node_modules'));
    const command=join(f.root,'scripts/server-preflight.mjs'),lsof=join(f.root,'bin/lsof'),env={...process.env,PATH:join(f.root,'bin')+':'+process.env.PATH};
    writeFileSync(lsof,'#!/bin/sh\nexit 1\n',{mode:0o700});let result=spawnSync(process.execPath,[command],{env,encoding:'utf8'});assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/コピー前後で一致/);assert.match(result.stdout,/¥8,800/);assert.ok(!result.stdout.includes(f.key));assert.ok(!result.stdout.includes('Private'));
    writeFileSync(lsof,'#!/bin/sh\nexit 0\n');result=spawnSync(process.execPath,[command],{env,encoding:'utf8'});assert.equal(result.status,1);assert.match(result.stderr,/control \+ C/);assert.ok(!result.stderr.includes(f.key));
  }finally{f.close();}
});
