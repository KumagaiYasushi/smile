import {NextRequest,NextResponse} from 'next/server';
import {currentUser,requireMember,privateJson} from '@/lib/auth-server';
import {getDb} from '@/lib/db';
import {createGmailStore} from '@/lib/gmail';
import {createReceiptMailStore} from '@/lib/receipt-mail';
import {parseId,TaskError} from '@/types/task';
export const runtime='nodejs';
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string;pid:string}>}){
  const denied=await requireMember(request);if(denied)return denied;
  try{
    const {id,pid}=await params,actor=(await currentUser())!;
    if(request.nextUrl.searchParams.getAll('token').length!==1)throw new TaskError('確認内容を作り直してください');
    const pdf=createReceiptMailStore(getDb(),createGmailStore(getDb())).pdf(parseId(id),parseId(pid),actor.id,request.nextUrl.searchParams.get('token'));
    return new NextResponse(new Uint8Array(pdf),{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="receipt-mail-preview.pdf"','Cache-Control':'no-store','Vary':'Cookie','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
  }catch(e){return privateJson({error:e instanceof TaskError?e.message:'PDFを取得できませんでした'},e instanceof TaskError?e.status:500);}
}
