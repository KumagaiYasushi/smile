import {TaskError} from './task.ts';
import type {ParticipantFields} from './participant.ts';
export const KANA_GROUPS=['あ','か','さ','た','な','は','ま','や','ら','わ'] as const;
export type KanaGroup='all'|'unregistered'|typeof KANA_GROUPS[number];
export const KANA_LABELS:Record<KanaGroup,string>={all:'すべて',あ:'あ',か:'か',さ:'さ',た:'た',な:'な',は:'は',ま:'ま',や:'や',ら:'ら',わ:'わ',unregistered:'読み未登録'};
export function kanaSearchText(value:string){return value.normalize('NFKC').replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60)).replace(/ヷ/g,'わ゙').replace(/ヸ/g,'ゐ゙').replace(/ヹ/g,'ゑ゙').replace(/ヺ/g,'を゙').toLocaleLowerCase('ja-JP');}
export function normalizeParticipantKana(value:unknown){
  if(typeof value!=='string'||value.length>200)throw new TaskError('読み方は200文字以内のひらがな・カタカナで入力してください');
  const text=kanaSearchText(value).replace(/\s+/g,' ').trim();
  if(text&&(!/^[ぁ-ゖゝゞ゙゚ー・ ]+$/u.test(text)||!/^[ぁ-ゖ]/u.test(text)))throw new TaskError('読み方はひらがな・カタカナで入力してください。未登録の場合は空欄にできます');
  return text;
}
export function participantKanaGroup(value?:string):Exclude<KanaGroup,'all'>{
  if(!value)return 'unregistered';let kana:string;try{kana=normalizeParticipantKana(value);}catch{return 'unregistered';}
  const first=kana.normalize('NFD')[0];
  const rows=['あいうえおぁぃぅぇぉ','かきくけこゕゖ','さしすせそ','たちつてとっ','なにぬねの','はひふへほ','まみむめも','やゆよゃゅょ','らりるれろ','わゐゑをんゎ'];
  const index=rows.findIndex(row=>row.includes(first));return index<0?'unregistered':KANA_GROUPS[index];
}
export function filterParticipantKana<T extends {name_kana?:string}>(people:readonly T[],group:KanaGroup){return people.filter(p=>group==='all'||participantKanaGroup(p.name_kana)===group);}
export function onlyParticipantKanaChanged(before:ParticipantFields,after:ParticipantFields){return Object.keys(after).filter(k=>k!=='name_kana').every(k=>before[k as keyof ParticipantFields]===after[k as keyof ParticipantFields]);}
