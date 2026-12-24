import {paymentDifferenceLabel} from '../lib/participant-balance.ts';
import type {Participant} from './participant.ts';
import {ROLE_LABELS} from './participant.ts';
import {receptionLabel} from './participant-reception.ts';
import {participantPaymentLabel} from '../lib/participant-sort.ts';
import {TaskError} from './task.ts';
export const EXPORT_COLUMNS={name:'氏名',name_kana:'読み方',role:'職種',reception:'受付状態',payment:'入金状態',attendance:'出席状況',email:'メールアドレス',phone:'電話番号',amount_due:'請求額',paid_amount:'実入金額',difference:'差額',receipt_number:'領収書番号'} as const;
export type ExportColumn=keyof typeof EXPORT_COLUMNS;
export type ExportSource='roster'|'check-in';
export type ExportPerson=Pick<Participant,'id'|'name'|'role'|'email'|'phone'|'reception_status'|'payment_status'|'payment_confirmed_at'|'attended'>&Partial<Pick<Participant,'name_kana'|'amount_due'|'paid_amount'|'receipt_number'>>;
export const DEFAULT_EXPORT_COLUMNS:ExportColumn[]=['name','name_kana','role','reception','payment','attendance'];
export function allowedExportColumns(source:ExportSource){return Object.keys(EXPORT_COLUMNS).filter(key=>source==='roster'||!['amount_due','paid_amount','difference','receipt_number'].includes(key)) as ExportColumn[];}
const plain=(value:string)=>value.replace(/[\u0000-\u001f\u007f]/g,' ');
export function participantExportCells(p:ExportPerson,columns:readonly ExportColumn[]){return columns.map(key=>plain(key==='name'?p.name:key==='name_kana'?p.name_kana||'未登録':key==='role'?ROLE_LABELS[p.role]:key==='reception'?receptionLabel(p.reception_status):key==='payment'?participantPaymentLabel(p):key==='attendance'?p.attended?'出席':'未確認':key==='amount_due'?p.amount_due==null?'未設定':`¥${p.amount_due.toLocaleString('ja-JP')}`:key==='paid_amount'?p.paid_amount==null?'未確認':`¥${p.paid_amount.toLocaleString('ja-JP')}`:key==='difference'?paymentDifferenceLabel({...p,amount_due:p.amount_due??null,paid_amount:p.paid_amount??null}):p[key]||'—'));}
export function parseParticipantExport(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new TaskError('出力の指定が不正です');const p=value as Record<string,unknown>;
  if(Object.keys(p).some(k=>!['source','columns','rows','caption'].includes(k))||!['roster','check-in'].includes(p.source as string)||!Array.isArray(p.columns)||!p.columns.length||!p.columns.includes('name')||new Set(p.columns).size!==p.columns.length||p.columns.some(c=>!allowedExportColumns(p.source as ExportSource).includes(c))||!Array.isArray(p.rows)||!p.rows.length||p.rows.length>5000||typeof p.caption!=='string'||p.caption.length>500)throw new TaskError('出力対象と項目を確認してください。1回に出力できるのは5000名までです');
  const columns=p.columns as ExportColumn[],ids=new Set<number>();
  const rows=p.rows.map(row=>{if(!row||typeof row!=='object'||Array.isArray(row))throw new TaskError('出力対象が不正です');const r=row as Record<string,unknown>;if(Object.keys(r).length!==2||!Number.isSafeInteger(r.id)||(r.id as number)<1||ids.has(r.id as number)||!Array.isArray(r.cells)||r.cells.length!==columns.length||r.cells.some(v=>typeof v!=='string'||v.length>1000))throw new TaskError('出力対象と表示内容を確認してください');ids.add(r.id as number);return {id:r.id as number,cells:r.cells as string[]};});
  return {source:p.source as ExportSource,columns,rows,caption:plain(p.caption)};
}
