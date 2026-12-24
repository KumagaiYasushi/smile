import {NextRequest,NextResponse} from 'next/server';
import {requireMember,privateJson} from '@/lib/auth-server';
import {getDb} from '@/lib/db';
import {createReceiptStore} from '@/lib/receipts';
import {renderReceiptPdf} from '@/lib/receipt-pdf';
import {createReceiptNameStore} from '@/lib/receipt-addressee';
import {parseReceiptRevision,receiptPdfFilename} from '@/types/receipt-addressee';
import {parseId,TaskError} from '@/types/task';
export const runtime='nodejs';
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string;pid:string}>}){const denied=await requireMember(request);if(denied)return denied;try{if(request.nextUrl.searchParams.getAll('revision').length>1)throw new TaskError('領収書の版の指定が不正です');const p=await params,db=getDb(),original=createReceiptStore(db).get(parseId(p.id),parseId(p.pid)),revision=parseReceiptRevision(request.nextUrl.searchParams.get('revision')??'0'),receipt=createReceiptNameStore(db).document(original,revision),bytes=await renderReceiptPdf(receipt);return new NextResponse(new Uint8Array(bytes),{headers:{'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="${receiptPdfFilename(receipt.receipt_number,revision)}"`,'Cache-Control':'no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'}});}catch(error){return privateJson({error:error instanceof TaskError?error.message:'領収書PDFを作成できませんでした'},error instanceof TaskError?error.status:500);}}
