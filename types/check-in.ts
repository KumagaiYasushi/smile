import type {Participant} from './participant.ts';
import type {EventType} from './seminar.ts';
import {kanaSearchText} from './participant-kana.ts';
import {TaskError} from './task.ts';
export type CheckInPerson=Pick<Participant,'id'|'seminar_id'|'name'|'name_kana'|'role'|'email'|'phone'|'payment_status'|'payment_confirmed_at'|'attended'|'reception_status'|'reception_revision'>&{version:string};
export type CheckInData={event:{id:number;name:string;event_type:EventType;dates:string[]};participants:CheckInPerson[];checked_at:string};
export function parseCheckIn(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new TaskError('出席登録の入力が不正です');
  const input=value as Record<string,unknown>;
  if(Object.keys(input).length!==3||Object.keys(input).some(k=>!['attended','expected_version','reception_confirmed'].includes(k))||typeof input.attended!=='boolean'||typeof input.reception_confirmed!=='boolean'||typeof input.expected_version!=='string'||!/^[a-f0-9]{64}$/.test(input.expected_version))throw new TaskError('出席と確認情報だけを指定してください');
  return {attended:input.attended,expected_version:input.expected_version,reception_confirmed:input.reception_confirmed};
}
export function checkInNeedsReceptionConfirmation(person:Pick<CheckInPerson,'reception_status'>){return person.reception_status===null||person.reception_status==='pending';}
export function checkInBlocked(person:Pick<CheckInPerson,'reception_status'>){return person.reception_status==='cancelled'||person.reception_status==='waitlisted';}
export function searchCheckIn<T extends Pick<CheckInPerson,'name'|'email'|'phone'>&{name_kana?:string}>(people:readonly T[],search:string){
  const key=kanaSearchText(search.trim());
  return people.filter(p=>!key||[p.name,p.name_kana??'',p.email,p.phone].some(v=>kanaSearchText(v).includes(key)));
}
