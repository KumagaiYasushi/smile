import type {TaskMailDraft} from './task-message.ts';
export type ReceiptMailInfo={
  participant_name:string; context:string; draft:TaskMailDraft;
  receipt:{number:string;amount:number;name:string;issue_date:string;revision:number}|null;
  sender:string; connected:boolean; verification:boolean; phase:string|null; error:string;
};
export type ReceiptMailPreview={token:string;draft:TaskMailDraft;sender:string;receipt:NonNullable<ReceiptMailInfo['receipt']>;expires_at:string};
export function receiptMailPhase(phase:string|null){
  if(phase==='SENT')return '送信済み';
  if(phase==='SENDING')return '送信処理中';
  if(phase==='UNKNOWN')return '送信結果の確認待ち';
  return '送信前の確認待ち';
}
