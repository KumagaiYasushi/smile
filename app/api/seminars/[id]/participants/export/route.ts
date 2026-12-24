import {NextRequest,NextResponse} from 'next/server';
import {requireMember,privateJson} from '@/lib/auth-server';
import {getSeminarById,getParticipantsBySeminar} from '@/lib/db';
import {parseParticipantExport,participantExportCells} from '@/types/participant-export';
import {renderParticipantListPdf} from '@/lib/participant-list-pdf';
import {TaskError,parseId} from '@/types/task';
export const runtime='nodejs';
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  const denied=await requireMember(request);if(denied)return denied;
  try{
    const id=parseId((await params).id),event=getSeminarById(id);if(!event)throw new TaskError('イベントが見つかりません',404);
    const text=await request.text();if(Buffer.byteLength(text)>8*1024*1024)throw new TaskError('出力の指定が大きすぎます',413);
    const input=parseParticipantExport(JSON.parse(text)),people=new Map(getParticipantsBySeminar(id).map(p=>[p.id,p]));
    const rows=input.rows.map(row=>{const p=people.get(row.id);if(!p)throw new TaskError('出力対象の参加者が見つかりません。名簿を読み直してください',409);const cells=participantExportCells(p,input.columns);if(JSON.stringify(cells)!==JSON.stringify(row.cells))throw new TaskError('参加者の表示内容が変わっています。名簿を読み直してから出力してください',409);return cells;});
    const pdf=await renderParticipantListPdf({event_name:event.name,columns:input.columns,rows,caption:input.caption,created_at:new Date().toISOString()});
    return new NextResponse(new Uint8Array(pdf),{headers:{'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="smile-participants-${id}.pdf"`,'Cache-Control':'no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'}});
  }catch(e){return privateJson({error:e instanceof TaskError?e.message:e instanceof SyntaxError?'入力形式が不正です':'名簿PDFを作成できませんでした'},e instanceof TaskError?e.status:e instanceof SyntaxError?400:500);}
}
