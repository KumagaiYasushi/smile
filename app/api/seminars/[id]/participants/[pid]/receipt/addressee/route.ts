import { NextRequest } from 'next/server';
import { currentUser,requireMember } from '@/lib/auth-server';
import { getDb } from '@/lib/db';
import { createReceiptStore } from '@/lib/receipts';
import { createReceiptNameStore } from '@/lib/receipt-addressee';
import { participantResponse } from '@/lib/participants-server';
import { parseId,TaskError } from '@/types/task';
import { parseReceiptRevision } from '@/types/receipt-addressee';
type Params={params:Promise<{id:string;pid:string}>};
export async function GET(request:NextRequest,{params}:Params) {
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(async()=>{
    if(request.nextUrl.searchParams.getAll('before').length>1)throw new TaskError('履歴の指定が不正です');
    const {id,pid}=await params,db=getDb(),original=createReceiptStore(db).get(parseId(id),parseId(pid));
    const cursor=request.nextUrl.searchParams.get('before');
    return createReceiptNameStore(db).history(original,cursor===null?null:parseReceiptRevision(cursor,false));
  });
}
export async function POST(request:NextRequest,{params}:Params) {
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(async()=>{
    const actor=await currentUser();if(!actor)throw new TaskError('ログインが必要です',401);
    const {id,pid}=await params,db=getDb(),original=createReceiptStore(db).get(parseId(id),parseId(pid));
    const input=await request.json(),store=createReceiptNameStore(db);
    return db.transaction(()=>({...store.save(original,input,actor.id),history:store.history(original)})).immediate();
  });
}
