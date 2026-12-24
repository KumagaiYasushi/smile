import {NextRequest} from 'next/server';
import {currentUser,requireMember} from '@/lib/auth-server';
import {participantResponse} from '@/lib/participants-server';
import {getDb} from '@/lib/db';
import {createGmailStore} from '@/lib/gmail';
import {createReceiptMailStore} from '@/lib/receipt-mail';
import {createMailHistoryStore} from '@/lib/mail-history';
import {parseId,TaskError} from '@/types/task';
export const runtime='nodejs';
type Context={params:Promise<{id:string;pid:string}>};
export async function GET(request:NextRequest,{params}:Context){
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(async()=>{const {id,pid}=await params,actor=(await currentUser())!;return createReceiptMailStore(getDb(),createGmailStore(getDb())).read(parseId(id),parseId(pid),actor.id);});
}
export async function POST(request:NextRequest,{params}:Context){
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(async()=>{
    const {id,pid}=await params,eventId=parseId(id),participantId=parseId(pid),actor=(await currentUser())!,db=getDb(),gateway=createGmailStore(db),store=createReceiptMailStore(db,gateway);
    if(Number(request.headers.get('content-length'))>100000)throw new TaskError('入力が長すぎます',413);
    const text=await request.text();if(Buffer.byteLength(text)>100000)throw new TaskError('入力が長すぎます',413);
    const value=JSON.parse(text);
    if(!value||typeof value!=='object'||Array.isArray(value))throw new TaskError('操作が不正です');
    const {action,...input}=value;
    if(action==='prepare')return store.prepare(eventId,participantId,actor.id,input);
    if(action==='send')return store.send(eventId,participantId,actor.id,input,process.env.APP_ORIGIN||request.nextUrl.origin);
    if(action==='status'&&Object.keys(input).length===0){
      store.read(eventId,participantId,actor.id);
      if(process.env.SMILE_VERIFICATION_MODE!=='1')await createMailHistoryStore(db).sync(actor.id,gateway);
      db.prepare(`UPDATE participant_mail_outbox SET phase='SENT',sent_at=(SELECT h.sent_at FROM outbound_mail_history h WHERE h.source='PARTICIPANT' AND h.source_id=participant_mail_outbox.id),last_error=''
        WHERE seminar_id=? AND participant_id=? AND kind='PAYMENT' AND phase IN ('SENDING','UNKNOWN') AND EXISTS(SELECT 1 FROM outbound_mail_history h WHERE h.source='PARTICIPANT' AND h.source_id=participant_mail_outbox.id AND h.phase='SENT')`).run(eventId,participantId);
      return store.read(eventId,participantId,actor.id);
    }
    throw new TaskError('操作が不正です');
  });
}
