import type { Participant } from '../types/participant.ts';

export const PARTICIPANT_SORT_OPTIONS = {
  registered: '登録順',
  reception: '受付状態順',
  payment: '入金状態順',
  attendance: '出席状況順',
  combined: '受付状態 → 入金状態 → 出席状況',
} as const;
export type ParticipantSortPreference = { field: keyof typeof PARTICIPANT_SORT_OPTIONS; direction: 'asc' | 'desc' };
type SortableParticipant = Pick<Participant, 'reception_status' | 'payment_status' | 'payment_confirmed_at' | 'attended'>;
const receptionRank = { pending: 0, confirmed: 1, waitlisted: 2, cancelled: 3, unset: 4 };
const receptionOrder = ['受付確認待ち','受付確定','キャンセル待ち','キャンセル','未設定'];
const paymentOrder = ['未入金','入金確認待ち','入金済'];
const attendanceOrder = ['未確認','出席'];

function paymentRank(participant: Pick<Participant,'payment_status'|'payment_confirmed_at'>) {
  return participant.payment_status === 'unpaid' ? 0 : participant.payment_confirmed_at ? 2 : 1;
}
export function participantPaymentLabel(participant: Pick<Participant,'payment_status'|'payment_confirmed_at'>) {
  return paymentOrder[paymentRank(participant)];
}
export function parseParticipantSortPreference(value: unknown): ParticipantSortPreference {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const input=value as Record<string,unknown>;
    if (typeof input.field==='string' && Object.hasOwn(PARTICIPANT_SORT_OPTIONS,input.field) && (input.direction==='asc'||input.direction==='desc')) {
      return {field:input.field as ParticipantSortPreference['field'],direction:input.direction};
    }
  }
  return {field:'registered',direction:'asc'};
}
export function sortParticipants<T extends SortableParticipant>(participants: readonly T[], preference: ParticipantSortPreference): T[] {
  const result=[...participants];
  if (preference.field==='registered') return preference.direction==='asc'?result:result.reverse();
  const keys=preference.field==='combined'?['reception','payment','attendance'] as const:[preference.field];
  const rank=(person:T,key:string)=>key==='reception'?receptionRank[person.reception_status??'unset']:key==='payment'?paymentRank(person):person.attended?1:0;
  return result.sort((a,b)=>{
    for(const key of keys){const difference=rank(a,key)-rank(b,key);if(difference)return preference.direction==='asc'?difference:-difference;}
    return 0; // Stable sort retains the original registration order within equal groups.
  });
}
export function participantSortDescription(preference:ParticipantSortPreference) {
  const order=(items:readonly string[])=>(preference.direction==='asc'?[...items]:[...items].reverse()).join(' → ');
  if(preference.field==='registered')return preference.direction==='asc'?'元の登録順で表示します。':'元の登録順を逆にして表示します。';
  if(preference.field==='reception')return order(receptionOrder);
  if(preference.field==='payment')return order(paymentOrder);
  if(preference.field==='attendance')return order(attendanceOrder);
  return `受付：${order(receptionOrder)}／入金：${order(paymentOrder)}／出席：${order(attendanceOrder)}`;
}
