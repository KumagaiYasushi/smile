import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type Database from 'better-sqlite3';
import type {createGmailStore} from './gmail.ts';
import {createReceiptStore} from './receipts.ts';
import {createReceiptNameStore} from './receipt-addressee.ts';
import {renderReceiptPdf} from './receipt-pdf.ts';
import {createParticipantMailStore,participantMime} from './participant-mail.ts';
import {createMailHistoryStore} from './mail-history.ts';
import {canIssueReceipt} from '../types/participant.ts';
import type {Participant} from '../types/participant.ts';
import {parseTaskMail} from '../types/task-message.ts';
import type {TaskMailDraft} from '../types/task-message.ts';
import {TaskError} from '../types/task.ts';
import type {ReceiptMailInfo,ReceiptMailPreview} from '../types/receipt-mail.ts';

type Gateway=Pick<ReturnType<typeof createGmailStore>,'status'|'request'>;
type Review={token_hash:string;seminar_id:number;participant_id:number;actor_id:number;context:string;draft_json:string;receipt_json:string;pdf:Buffer;sender:string;expires_at:string};
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const locked=(phase:string|undefined)=>!!phase&&['SENT','SENDING','UNKNOWN'].includes(phase);
export function createReceiptMailStore(db:Database.Database,gateway:Gateway){
  createParticipantMailStore(db);
  db.exec(`CREATE TABLE IF NOT EXISTS participant_receipt_mail_reviews(
    token_hash TEXT PRIMARY KEY,seminar_id INTEGER NOT NULL REFERENCES seminars(id) ON DELETE CASCADE,
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,actor_id INTEGER NOT NULL,
    context TEXT NOT NULL,draft_json TEXT NOT NULL,receipt_json TEXT NOT NULL,pdf BLOB NOT NULL,
    sender TEXT NOT NULL,expires_at TEXT NOT NULL,used_at TEXT);`);
  function scope(id:number,pid:number,actor:number){
    if(!db.prepare('SELECT id FROM auth_users WHERE id=? AND active=1').get(actor))throw new TaskError('有効な運営メンバーとしてログインしてください',403);
    const person=db.prepare('SELECT * FROM participants WHERE id=? AND seminar_id=?').get(pid,id) as Participant|undefined;
    if(!person)throw new TaskError('参加者が見つかりません',404);
    const reception=db.prepare('SELECT status FROM participant_reception WHERE participant_id=? AND seminar_id=?').get(pid,id) as {status:string}|undefined;
    let receipt:ReturnType<ReturnType<typeof createReceiptNameStore>['document']>|null=null,revision=0;
    try{const original=createReceiptStore(db).get(id,pid);revision=createReceiptNameStore(db).history(original).current_revision;receipt=createReceiptNameStore(db).document(original,revision);}catch(e){if(!(e instanceof TaskError&&e.status===404))throw e;}
    const connection=gateway.status(actor),sender=connection.email??'';
    const context=digest(JSON.stringify({name:person.name,email:person.email,payment:person.payment_status,method:person.payment_method,amount:person.paid_amount,confirmed:person.payment_confirmed_at,reception:reception?.status??null,receipt,actor,sender}));
    const job=db.prepare("SELECT id,phase,last_error FROM participant_mail_outbox WHERE seminar_id=? AND participant_id=? AND kind='PAYMENT'").get(id,pid) as {id:number;phase:string;last_error:string}|undefined;
    // Historical delivery snapshots also lock sending, even if an old outbox row is inconsistent.
    const history=job?db.prepare("SELECT phase FROM outbound_mail_history WHERE source='PARTICIPANT' AND source_id=? AND phase IN ('SENT','PENDING','UNKNOWN')").get(job.id) as {phase:string}|undefined:undefined;
    const phase=history?.phase==='SENT'?'SENT':history&&job&&!locked(job.phase)?'UNKNOWN':job?.phase??null;
    return {person,receipt,revision,connection,sender,context,job,phase,reception:reception?.status};
  }
  function eligible(s:ReturnType<typeof scope>){
    if(!canIssueReceipt(s.person))throw new TaskError('銀行振込の入金登録を保存してから確認してください',409);
    if(['waitlisted','cancelled'].includes(s.reception??''))throw new TaskError('キャンセル・キャンセル待ちの参加者は送信対象外です。受付状態を確認してください',409);
    if(!s.receipt)throw new TaskError('先に領収書を発行し、宛名と金額を確認してください',409);
    if(locked(s.phase??undefined))throw new TaskError('送信済み、処理中、または送信結果の確認待ちです。再送せず送信履歴と状況を確認してください',409);
  }
  function read(id:number,pid:number,actor:number):ReceiptMailInfo{
    const s=scope(id,pid,actor),receipt=s.receipt;
    const draft={to:s.person.email,subject:`【${(receipt?.event_name??'イベント').slice(0,70)}】入金確認と領収書のご案内`,body:`${s.person.name} 様\n\nご入金を確認いたしました。お振り込みいただき、ありがとうございます。\n領収書をPDFで添付しておりますので、ご確認ください。\n\n■ イベント名\n${receipt?.event_name??''}\n\n■ 入金確認額\n${(receipt?.amount??s.person.paid_amount??0).toLocaleString('ja-JP')}円\n\nご不明な点は、このメールへご返信ください。\n\n歯周基本治療研究会`};
    let error='';try{eligible(s);}catch(e){error=e instanceof Error?e.message:'送信条件を確認してください';}
    return {participant_name:s.person.name,context:s.context,draft,receipt:receipt?{number:receipt.receipt_number,amount:receipt.amount,name:receipt.participant_name,issue_date:receipt.issue_date,revision:s.revision}:null,sender:s.sender,connected:!!(s.connection.configured&&s.connection.connected&&s.sender),verification:process.env.SMILE_VERIFICATION_MODE==='1',phase:s.phase,error};
  }
  function review(id:number,pid:number,actor:number,token:unknown){
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw new TaskError('確認内容を作り直してください',409);
    const row=db.prepare('SELECT * FROM participant_receipt_mail_reviews WHERE token_hash=? AND seminar_id=? AND participant_id=? AND actor_id=? AND used_at IS NULL').get(digest(token),id,pid,actor) as Review|undefined;
    if(!row||Date.parse(row.expires_at)<Date.now())throw new TaskError('確認内容の有効期限が切れました。作り直してください',409);
    const s=scope(id,pid,actor);eligible(s);
    if(s.context!==row.context)throw new TaskError('宛先・入金・受付状態・領収書・送信元が変わりました。最新の内容で確認し直してください',409);
    return {row,s};
  }
  return {
    read,
    async prepare(id:number,pid:number,actor:number,value:unknown):Promise<ReceiptMailPreview>{
      if(!value||typeof value!=='object'||Array.isArray(value))throw new TaskError('確認内容が不正です');
      const v=value as Record<string,unknown>;
      if(Object.keys(v).some(k=>!['draft','context'].includes(k)))throw new TaskError('確認内容が不正です');
      const draft=parseTaskMail(v.draft);if(!draft.to)throw new TaskError('宛先のメールアドレスを入力してください');
      const s=scope(id,pid,actor);eligible(s);
      if(v.context!==s.context)throw new TaskError('内容が変更されています。画面を読み直してください',409);
      // Preparing never issues a receipt. Store the exact displayed version and attachment bytes.
      const pdf=await renderReceiptPdf(s.receipt!),token=randomBytes(32).toString('hex'),expires_at=new Date(Date.now()+30*60000).toISOString();
      db.transaction(()=>{const live=scope(id,pid,actor);eligible(live);if(live.context!==s.context)throw new TaskError('内容が変更されています。画面を読み直してください',409);
        db.prepare('INSERT INTO participant_receipt_mail_reviews(token_hash,seminar_id,participant_id,actor_id,context,draft_json,receipt_json,pdf,sender,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(digest(token),id,pid,actor,s.context,JSON.stringify(draft),JSON.stringify(s.receipt),pdf,s.sender,expires_at);
      }).immediate();
      return {token,draft,sender:s.sender,receipt:read(id,pid,actor).receipt!,expires_at};
    },
    pdf(id:number,pid:number,actor:number,token:unknown){const {row}=review(id,pid,actor,token);return row.pdf;},
    async send(id:number,pid:number,actor:number,value:unknown,origin:string){
      if(process.env.SMILE_VERIFICATION_MODE==='1')throw new TaskError('検証用環境では実メールを送信しません。宛先・本文・PDFの確認まで行えます',403);
      if(!value||typeof value!=='object'||Array.isArray(value))throw new TaskError('送信内容が不正です');
      const v=value as Record<string,unknown>;
      if(Object.keys(v).some(k=>!['token','confirmed'].includes(k))||v.confirmed!==true)throw new TaskError('宛先・本文・PDFを確認してください');
      const messageId=`<smile-receipt-${randomUUID()}@${new URL(origin).hostname}>`,started=new Date().toISOString(),history=createMailHistoryStore(db);
      const claimed=db.transaction(()=>{
        const {row,s}=review(id,pid,actor,v.token);
        if(!s.connection.configured||!s.connection.connected||!s.sender)throw new TaskError('送信元のGmail接続を確認してください',409);
        const draft=JSON.parse(row.draft_json) as TaskMailDraft;
        db.prepare(`INSERT INTO participant_mail_outbox(seminar_id,participant_id,kind,phase,recipient,subject,body) VALUES(?,?,'PAYMENT','BLOCKED',?,?,?) ON CONFLICT(participant_id,kind) DO NOTHING`).run(id,pid,draft.to,draft.subject,draft.body);
        const job=db.prepare("SELECT id,phase FROM participant_mail_outbox WHERE participant_id=? AND seminar_id=? AND kind='PAYMENT'").get(pid,id) as {id:number;phase:string};
        if(locked(job.phase))throw new TaskError('送信済みまたは結果確認待ちです。再送しません',409);
        db.prepare("UPDATE participant_mail_outbox SET phase='SENDING',recipient=?,subject=?,body=?,message_id=?,sender=?,receipt_id=?,started_at=?,last_error='' WHERE id=?").run(draft.to,draft.subject,draft.body,messageId,s.sender,s.receipt!.id,started,job.id);
        history.capture({source:'PARTICIPANT',source_id:job.id,event_id:id,event_name:s.receipt!.event_name,kind:'PAYMENT',recipient:draft.to,recipient_name:s.person.name,sender:s.sender,subject:draft.subject,body:draft.body,message_id:messageId,owner_id:actor,started_at:started,attachment_pdf:row.pdf,receipt:JSON.parse(row.receipt_json)});
        db.prepare('UPDATE participant_receipt_mail_reviews SET used_at=? WHERE token_hash=?').run(started,row.token_hash);
        return {jobId:job.id,draft,pdf:row.pdf,sender:s.sender};
      }).immediate();
      try{
        const remote=await gateway.request(actor,'/messages/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({raw:participantMime({...claimed.draft,recipient:claimed.draft.to,message_id:messageId},claimed.sender,claimed.pdf)})});
        if(typeof remote.id!=='string')throw new Error('送信結果不明');
        const sentAt=new Date().toISOString();
        db.transaction(()=>{history.confirm('PARTICIPANT',claimed.jobId,messageId,sentAt,remote.id as string);db.prepare("UPDATE participant_mail_outbox SET phase='SENT',gmail_id=?,sent_at=?,last_error='' WHERE id=? AND message_id=?").run(remote.id,sentAt,claimed.jobId,messageId);}).immediate();
        return {phase:'SENT',message:'領収書メールを送信しました'};
      }catch(e){
        const known=e instanceof TaskError&&[400,401,403,409,424,503].includes(e.status),phase=known?'BLOCKED':'UNKNOWN';
        db.transaction(()=>{history.failed('PARTICIPANT',claimed.jobId,messageId,known);db.prepare('UPDATE participant_mail_outbox SET phase=?,last_error=? WHERE id=? AND message_id=?').run(phase,known?'送信できませんでした。接続と宛先を確認し、改めて個別確認してください':'送信結果の確認待ちです。自動再送しません',claimed.jobId,messageId);}).immediate();
        return {phase,message:known?'送信できませんでした。再確認が必要です':'送信結果の確認待ちです。再送せず送信状況を確認してください'};
      }
    },
  };
}
