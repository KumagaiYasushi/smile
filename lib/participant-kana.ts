import type Database from 'better-sqlite3';
import {normalizeParticipantKana} from '../types/participant-kana.ts';
import {TaskError} from '../types/task.ts';
export function saveParticipantKana(db:Database.Database,eventId:number,pid:number,value:unknown,actor:number){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new TaskError('読み方の入力が不正です');const body=value as Record<string,unknown>;
  if(Object.keys(body).length!==2||Object.keys(body).some(k=>!['name_kana','expected_name_kana'].includes(k))||typeof body.expected_name_kana!=='string'||body.expected_name_kana.length>200)throw new TaskError('読み方と確認情報だけを指定してください');
  const name_kana=normalizeParticipantKana(body.name_kana);
  return db.transaction(()=>{
    if(!db.prepare('SELECT id FROM auth_users WHERE id=? AND active=1').get(actor))throw new TaskError('有効な運営メンバーとしてログインしてください',403);
    const p=db.prepare('SELECT name_kana FROM participants WHERE id=? AND seminar_id=?').get(pid,eventId) as {name_kana:string}|undefined;if(!p)throw new TaskError('参加者が見つかりません',404);
    if(p.name_kana===name_kana)return {name_kana,changed:false};
    if(p.name_kana!==body.expected_name_kana)throw new TaskError('ほかの操作で読み方が変更されています。名簿を読み直して確認してください',409);
    db.prepare('UPDATE participants SET name_kana=? WHERE id=? AND seminar_id=?').run(name_kana,pid,eventId);return {name_kana,changed:true};
  }).immediate();
}
