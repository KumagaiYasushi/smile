import { TaskError } from './task.ts';
import type { IssuedReceipt } from '../lib/receipts.ts';

export type ReceiptNameRevision = { revision:number; before_name:string; after_name:string; changed_at:string; actor:{id:number;email:string|null} };
export type ReceiptNameHistory = { current_revision:number; current_name:string; items:ReceiptNameRevision[]; next_before_revision:number|null };
export type ReceiptDocument = IssuedReceipt & { addressee_correction?:{revision:number;changed_at:string} };

export function parseReceiptRevision(value:unknown,allowOriginal=true):number {
  if(typeof value!=='string'||!(/^(0|[1-9]\d*)$/).test(value)||!Number.isSafeInteger(Number(value))||(!allowOriginal&&value==='0'))throw new TaskError('領収書の版の指定が不正です');
  return Number(value);
}
export function parseReceiptNameChange(value:unknown):{name:string;expected_revision:number} {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new TaskError('宛名の入力形式が不正です');
  const input=value as Record<string,unknown>;
  if(Object.keys(input).length!==2||!Object.hasOwn(input,'name')||!Object.hasOwn(input,'expected_revision'))throw new TaskError('宛名と更新番号だけを指定してください');
  if(typeof input.name!=='string'||!input.name.trim()||input.name.length>200||Array.from(input.name).some(char=>{const code=char.charCodeAt(0);return code<32||(code>=127&&code<=159)||code===0x2028||code===0x2029;}))throw new TaskError('宛名は改行を含まない1〜200文字で入力してください');
  if(typeof input.expected_revision!=='number'||!Number.isSafeInteger(input.expected_revision)||input.expected_revision<0||input.expected_revision>=Number.MAX_SAFE_INTEGER)throw new TaskError('宛名の更新番号が不正です');
  return {name:input.name.trim(),expected_revision:input.expected_revision};
}
export function receiptPdfFilename(receiptNumber:string,revision=0) {
  const safe=receiptNumber.replace(/[^A-Za-z0-9_-]/g,'_').slice(0,80)||'issued';
  return `receipt-${safe}${revision>0?`-name-v${revision}`:''}.pdf`;
}
