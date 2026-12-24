import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {normalizeParticipantKana,participantKanaGroup,filterParticipantKana} from '../types/participant-kana.ts';
import {saveParticipantKana} from '../lib/participant-kana.ts';
import {renderParticipantListPdf} from '../lib/participant-list-pdf.ts';
import {participantExportCells,parseParticipantExport,DEFAULT_EXPORT_COLUMNS} from '../types/participant-export.ts';
import {createReceiptStore} from '../lib/receipts.ts';
const directory=mkdtempSync(join(tmpdir(),'smile-kana-export-'));process.env.SMILE_DATA_DIR=directory;
const {getDb,createSeminar,createParticipant,getParticipantById,updateParticipant}=await import('../lib/db.ts');const db=getDb();db.exec("CREATE TABLE auth_users(id INTEGER PRIMARY KEY,active INTEGER,email TEXT);INSERT INTO auth_users VALUES(1,1,'fake@example.invalid')");
after(()=>{db.close();rmSync(directory,{recursive:true,force:true});});
function snapshot(){return Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(({name})=>[name,db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all()]));}
test('hiragana rows include voiced/small/half-width katakana; readings are not guessed from kanji',()=>{
  for(const [value,expected] of [['アオキ','あ'],['ｶﾞﾄｳ','か'],['ざとう','さ'],['ぢば','た'],['ﾊﾟﾊﾟ','は'],['ヴぁん','あ'],['ゃまだ','や'],['ヵとう','か'],['ゎたなべ','わ'],['んどう','わ'],['','unregistered'],['山田','unregistered']])assert.equal(participantKanaGroup(value),expected,value);
  assert.equal(normalizeParticipantKana('  ヤマダ　ハナコ  '),'やまだ はなこ');for(const invalid of ['山田','abc',123,'ーあ','あ'.repeat(201)])assert.throws(()=>normalizeParticipantKana(invalid));
  assert.equal(filterParticipantKana([{name_kana:'がとう'},{name_kana:''}], 'か').length,1);assert.equal(filterParticipantKana([{name_kana:''}], 'unregistered').length,1);
});
test('reading-only writes preserve attendance, payments, receipt snapshots and all other business records, including normal editor saves',()=>{
  const e=createSeminar({name:'【架空】読みとPDF',event_type:'SEMINAR',occurrence_type:'SINGLE',dates:['2027-06-01'],event_times:{},content:'',lecturer_name:'',assistant_members:[],fee_dental_hygienist:8000,fee_dentist:8000,fee_other:0,target_participants:'',venue:'',venue_fee:0,sns_announcement:'',notes:''},1),p=createParticipant({seminar_id:e.id,name:'架空参加者',role:'dentist',email:'fake@example.invalid',payment_status:'paid',payment_method:'bank_transfer',paid_amount:8800,amount_due:8000,attended:true,receipt_name:'架空医院'},1);
  createReceiptStore(db).issue(e.id,p.id,1);const before=snapshot();assert.equal(getParticipantById(p.id).name_kana,'');assert.equal(saveParticipantKana(db,e.id,p.id,{name_kana:'アオキ',expected_name_kana:''},1).name_kana,'あおき');
  const after=snapshot();for(const table of Object.keys(before))if(table==='participants'){const omit=rows=>rows.map(({name_kana,updated_at,...rest})=>{void name_kana;void updated_at;return rest;});assert.deepEqual(omit(before[table]),omit(after[table]));}else assert.deepEqual(after[table],before[table],table);
  assert.throws(()=>saveParticipantKana(db,e.id,p.id,{name_kana:'さとう',expected_name_kana:''},1),{status:409});assert.throws(()=>saveParticipantKana(db,e.id+999,p.id,{name_kana:'あおき',expected_name_kana:'あおき'},1),{status:404});
  const mailBefore=db.prepare('SELECT * FROM participant_mail_outbox').all();updateParticipant(p.id,{name_kana:'サトウ'},1);assert.equal(getParticipantById(p.id).name_kana,'さとう');assert.deepEqual(db.prepare('SELECT * FROM participant_mail_outbox').all(),mailBefore);
  const cells=participantExportCells(getParticipantById(p.id),['name','name_kana','amount_due','paid_amount','difference']);assert.deepEqual(cells,['架空参加者','さとう','¥8,000','¥8,800','過入金：¥800']);
});
test('export requests preserve explicit order and enforce scope/columns/duplicates and avoid implicit entire-roster output',()=>{
  const payload={source:'check-in',columns:DEFAULT_EXPORT_COLUMNS,rows:[{id:2,cells:['b','','','','','']},{id:1,cells:['a','','','','','']}],caption:'か／受付確定'};assert.deepEqual(parseParticipantExport(payload).rows.map(p=>p.id),[2,1]);
  for(const value of [{...payload,rows:[]},{...payload,rows:[payload.rows[0],payload.rows[0]]},{...payload,columns:['name','amount_due']},{...payload,columns:['name','name']},{...payload,rows:[{id:1,cells:['x']}]}])assert.throws(()=>parseParticipantExport(value));
});
test('Japanese PDF exports every selected row in order over multiple pages, including long names, original money and zero',async()=>{
  const columns=['name','name_kana','role','reception','payment','attendance','amount_due','paid_amount','difference','email','phone','receipt_number'];
  const rows=Array.from({length:130},(_,i)=>[String(i).padStart(3,'0')+'架空参加者','あおき てすと','歯科医師','受付確定','入金済','未確認','¥8,000','¥8,800','過入金：¥800','fake@example.invalid','090-0000-0000','MAC-REVIEW-1']);rows[0][0]+='長い氏名'.repeat(35);rows[0][1]='あ'.repeat(200);
  const bytes=await renderParticipantListPdf({event_name:'【架空】読みとPDF',columns,rows,caption:'絞り込み結果すべて／あ行',created_at:'2026-12-06T00:00:00Z'});assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
  const text=execFileSync('pdftotext',['-layout','-','-'],{input:bytes,encoding:'utf8'});for(const expected of ['000架空参加者','129架空参加者','8,800','過入金','MAC-REVIEW-1'])assert.ok(text.includes(expected),expected);assert.ok(text.indexOf('000架空参加者')<text.indexOf('129架空参加者'));
  assert.match(execFileSync('pdfinfo',['-'],{input:bytes,encoding:'utf8'}),/Pages:\s+(?:[2-9]|[1-9]\d+)\b/);
});
