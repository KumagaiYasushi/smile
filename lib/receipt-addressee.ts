import type Database from 'better-sqlite3';
import type { IssuedReceipt } from './receipts.ts';
import { TaskError } from '../types/task.ts';
import { parseReceiptNameChange } from '../types/receipt-addressee.ts';
import type { ReceiptNameHistory,ReceiptDocument,ReceiptNameRevision } from '../types/receipt-addressee.ts';

export function initReceiptNameSchema(db:Database.Database) {
  // Additive only: issued receipt snapshots, participant rows, and historical attachments stay intact.
  db.exec(`CREATE TABLE IF NOT EXISTS participant_receipt_name_revisions (
    receipt_id INTEGER NOT NULL REFERENCES participant_receipts(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>0 AND revision<=9007199254740991),
    before_name TEXT NOT NULL,after_name TEXT NOT NULL CHECK(length(after_name)>0 AND length(after_name)<=200),
    actor_id INTEGER NOT NULL,changed_at TEXT NOT NULL,PRIMARY KEY(receipt_id,revision));`);
}
type Row={revision:number;before_name:string;after_name:string;actor_id:number;actor_email:string|null;changed_at:string};
const publicRow=(row:Row):ReceiptNameRevision=>({revision:row.revision,before_name:row.before_name,after_name:row.after_name,changed_at:row.changed_at,actor:{id:row.actor_id,email:row.actor_email}});

export function createReceiptNameStore(db:Database.Database) {
  initReceiptNameSchema(db);
  function scope(original:IssuedReceipt) {
    if(!db.prepare('SELECT id FROM participant_receipts WHERE id=? AND seminar_id=? AND participant_id=?').get(original.id,original.seminar_id,original.participant_id))throw new TaskError('領収書が見つかりません',404);
  }
  function latest(original:IssuedReceipt) {
    return db.prepare('SELECT * FROM participant_receipt_name_revisions WHERE receipt_id=? ORDER BY revision DESC LIMIT 1').get(original.id) as Omit<Row,'actor_email'>|undefined;
  }
  return {
    document(original:IssuedReceipt,revision=0):ReceiptDocument {
      scope(original);
      if(!Number.isSafeInteger(revision)||revision<0)throw new TaskError('領収書の版の指定が不正です');
      if(revision===0)return original;
      const row=db.prepare('SELECT * FROM participant_receipt_name_revisions WHERE receipt_id=? AND revision=?').get(original.id,revision) as Omit<Row,'actor_email'>|undefined;
      if(!row)throw new TaskError('指定した宛名訂正版が見つかりません',404);
      return {...original,participant_name:row.after_name,addressee_correction:{revision:row.revision,changed_at:row.changed_at}};
    },
    history(original:IssuedReceipt,before:number|null=null):ReceiptNameHistory {
      if(before!==null&&(!Number.isSafeInteger(before)||before<1))throw new TaskError('履歴の指定が不正です');
      return db.transaction(()=>{
        scope(original);const current=latest(original);
        const rows=db.prepare(`SELECT n.*,u.email AS actor_email FROM participant_receipt_name_revisions n LEFT JOIN auth_users u ON u.id=n.actor_id
          WHERE n.receipt_id=? AND (? IS NULL OR n.revision<?) ORDER BY n.revision DESC LIMIT 51`).all(original.id,before,before) as Row[];
        const visible=rows.slice(0,50);
        return {current_revision:current?.revision??0,current_name:current?.after_name??original.participant_name,items:visible.map(publicRow),next_before_revision:rows.length>50?visible[visible.length-1].revision:null};
      }).deferred();
    },
    save(original:IssuedReceipt,value:unknown,actorId:number) {
      const input=parseReceiptNameChange(value);
      return db.transaction(()=>{
        scope(original);
        if(!db.prepare('SELECT id FROM auth_users WHERE id=? AND active=1').get(actorId))throw new TaskError('有効な運営メンバーとしてログインしてください',403);
        const current=latest(original),revision=current?.revision??0,currentName=current?.after_name??original.participant_name;
        if(revision!==input.expected_revision)throw new TaskError('ほかの操作で宛名が訂正されています。画面を再読み込みして確認してください',409);
        if(input.name===currentName)return {revision,changed:false};
        db.prepare('INSERT INTO participant_receipt_name_revisions(receipt_id,revision,before_name,after_name,actor_id,changed_at) VALUES(?,?,?,?,?,?)')
          .run(original.id,revision+1,currentName,input.name,actorId,new Date().toISOString());
        return {revision:revision+1,changed:true};
      }).immediate();
    },
  };
}
