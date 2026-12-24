import { TaskError } from './task.ts';
export const EVENT_MAIL_PURPOSES = { LECTURER: '講師への連絡', MATERIALS: '配布資料について' } as const;
export type EventMailPurpose = keyof typeof EVENT_MAIL_PURPOSES;
export type EventMailRecipient = { id: number; name: string; to: string };
export type EventMailFields = { purpose: EventMailPurpose; recipient_type: 'participant' | 'member' | 'manual'; recipient_id: number | null; recipient_name: string; to: string; subject: string; body: string; reference_url: string; recipients?: EventMailRecipient[] };
export type EventMailDraft = EventMailFields & { id: number; version: number; updated_at: string };
export type EventMailPerson = { id: number; name: string; email: string; eligible: boolean; receipt: boolean };
export type EventMailHub = { event: { name: string; dates: string[]; venue: string }; lecturers: string[]; people: EventMailPerson[]; members: { id: number; name: string; role: string }[]; limited: boolean; automatic_enabled: boolean; drafts: EventMailDraft[] };
export function parseEventMailFields(value: unknown): EventMailFields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TaskError('下書きの入力形式が不正です');
  const p = value as Record<string, unknown>, allowed = ['purpose','recipient_type','recipient_id','recipient_name','to','subject','body','reference_url','recipients'];
  if (Object.keys(p).some(k => !allowed.includes(k)) || typeof p.purpose !== 'string' || !Object.hasOwn(EVENT_MAIL_PURPOSES,p.purpose)) throw new TaskError('用途と変更する項目を確認してください');
  if (!['participant','member','manual'].includes(p.recipient_type as string) || (p.recipient_id !== null && (typeof p.recipient_id !== 'number' || !Number.isSafeInteger(p.recipient_id) || p.recipient_id < 1))) throw new TaskError('宛先候補の指定が不正です');
  if ((p.recipient_type === 'manual' && p.recipient_id !== null) || (p.purpose === 'MATERIALS' && p.recipient_type === 'manual')) throw new TaskError('配布資料の宛先は入金済み参加者か研究会メンバーから選択してください');
  for (const [key,max] of [['recipient_name',200],['to',254],['subject',200],['body',20000],['reference_url',2000]] as const) {
    if (typeof p[key] !== 'string' || p[key].length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(p[key] as string)) throw new TaskError('下書きの文字数と入力内容を確認してください');
  }
  if (/[\r\n]/.test(String(p.to)+String(p.subject)+String(p.recipient_name)+String(p.reference_url))) throw new TaskError('宛先・宛名・件名・URLには改行を入れないでください');
  const to = String(p.to).trim();
  if (to && !isEventMailAddress(to)) throw new TaskError('宛先は1件のメールアドレスで入力してください');
  let recipients: EventMailRecipient[] | undefined;
  if (Object.hasOwn(p,'recipients')) {
    if (p.purpose!=='MATERIALS'||p.recipient_type==='manual'||p.recipient_id!==null||to!==''||!Array.isArray(p.recipients)||p.recipients.length>5000) throw new TaskError('一括宛先の形式を確認してください');
    const ids=new Set<number>();
    recipients=p.recipients.map(value=>{
      if(!value||typeof value!=='object'||Array.isArray(value))throw new TaskError('一括宛先の内容を確認してください');
      const r=value as Record<string,unknown>;
      if(Object.keys(r).length!==3||Object.keys(r).some(k=>!['id','name','to'].includes(k))||typeof r.id!=='number'||!Number.isSafeInteger(r.id)||r.id<1||ids.has(r.id)||typeof r.name!=='string'||r.name.length>200||typeof r.to!=='string'||r.to.length>254||/[\u0000-\u001f\u007f]/.test(r.name+r.to))throw new TaskError('一括宛先の重複・文字数・入力形式を確認してください');
      ids.add(r.id);
      if(r.to.trim()&&!isEventMailAddress(r.to.trim()))throw new TaskError('各宛先には1件のメールアドレスを入力してください');
      return{id:r.id,name:r.name.trim(),to:r.to.trim()};
    });
  }
  const reference_url = String(p.reference_url).trim();
  if (reference_url) { try { const url = new URL(reference_url); if (url.protocol !== 'https:' || url.username || url.password) throw new Error(); } catch { throw new TaskError('資料の案内URLは認証情報を含まないHTTPS URLで入力してください'); } }
  return { purpose:p.purpose as EventMailPurpose,recipient_type:p.recipient_type as EventMailFields['recipient_type'],recipient_id:p.recipient_id as number|null,recipient_name:String(p.recipient_name).trim(),to,subject:String(p.subject).trim(),body:String(p.body),reference_url,...(recipients?{recipients}:{}) };
}
export const isEventMailAddress=(value:string)=>/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(value);
export function eventMailRecipientSummary(recipients:EventMailRecipient[]) {
  const counts=new Map<string,number>();let missing=0,invalid=0;
  for(const r of recipients){const email=r.to.trim();if(!email){missing++;continue;}if(!isEventMailAddress(email)){invalid++;continue;}const key=email.toLowerCase();counts.set(key,(counts.get(key)||0)+1);}
  return{selected:recipients.length,missing,invalid,unique:counts.size,duplicates:[...counts.values()].reduce((n,count)=>n+Math.max(0,count-1),0)};
}
export function emptyEventMail(purpose: EventMailPurpose): EventMailFields { return { purpose,recipient_type:purpose==='MATERIALS'?'participant':'manual',recipient_id:null,recipient_name:'',to:'',subject:'',body:'',reference_url:'' }; }
export function eventMailTemplate(event: EventMailHub['event'], draft: EventMailFields) {
  const name = draft.recipient_name || (draft.purpose === 'LECTURER' ? '講師のお名前' : 'ご担当者のお名前');
  const subject = `【${event.name.slice(0,100)}】${EVENT_MAIL_PURPOSES[draft.purpose]}`;
  const details = `イベント：${event.name}\n開催日：${event.dates.length?event.dates.join('、'):'日程未定'}`;
  const message = draft.purpose === 'LECTURER' ? `講師のご担当について、ご連絡いたします。\n\n${details}\n会場：${event.venue||'未定'}\n\n（ご相談・ご依頼の内容を入力してください）` : `配布資料についてご案内いたします。\n\n${details}\n\n資料の確認先：${draft.reference_url||'（資料の案内URLや配布方法を入力してください）'}\n\n（補足や利用方法を入力してください）`;
  return { subject, body:`${name}${draft.recipients?'':' 様'}\n\nお世話になっております。歯周基本治療研究会です。\n\n${message}\n\nどうぞよろしくお願いいたします。\n\n歯周基本治療研究会` };
}
export const eventMailCopyText=(draft:EventMailFields)=>`${draft.recipients?'':`宛先：${draft.to}\n`}件名：${draft.subject}\n\n${draft.body}${draft.reference_url&&!draft.body.includes(draft.reference_url)?`\n\n資料の案内URL：${draft.reference_url}`:''}`;
