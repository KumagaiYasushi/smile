import {createHash} from 'node:crypto';
import type Database from 'better-sqlite3';
import type {CheckInData,CheckInPerson} from '../types/check-in.ts';
import {parseCheckIn,checkInBlocked,checkInNeedsReceptionConfirmation} from '../types/check-in.ts';
import {TaskError} from '../types/task.ts';

type Row=Omit<CheckInPerson,'version'|'attended'>&{attended:number;updated_at:string};
const select=`SELECT p.*,r.status AS reception_status,COALESCE(r.revision,0) AS reception_revision
  FROM participants p LEFT JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=p.seminar_id`;
function publicRow(row:Row):CheckInPerson{
  return {id:row.id,seminar_id:row.seminar_id,name:row.name,name_kana:row.name_kana??'',role:row.role,email:row.email,phone:row.phone,
    payment_status:row.payment_status,payment_confirmed_at:row.payment_confirmed_at,attended:!!row.attended,
    reception_status:row.reception_status,reception_revision:row.reception_revision,
    version:createHash('sha256').update(JSON.stringify(row)).digest('hex')};
}
export function readCheckIn(db:Database.Database,id:number):CheckInData{
  return db.transaction(()=>{
    const event=db.prepare('SELECT id,name,event_type,dates FROM seminars WHERE id=?').get(id) as Omit<CheckInData['event'],'dates'>&{dates:string}|undefined;
    if(!event)throw new TaskError('イベントが見つかりません',404);
    const participants=(db.prepare(select+' WHERE p.seminar_id=? ORDER BY p.created_at,p.id').all(id) as Row[]).map(publicRow);
    return {event:{...event,dates:JSON.parse(event.dates)},participants,checked_at:new Date().toISOString()};
  }).deferred();
}
export function saveCheckIn(db:Database.Database,eventId:number,participantId:number,value:unknown,actorId:number){
  const input=parseCheckIn(value);
  return db.transaction(()=>{
    if(!db.prepare('SELECT id FROM auth_users WHERE id=? AND active=1').get(actorId))throw new TaskError('有効な運営メンバーとしてログインしてください',403);
    const row=db.prepare(select+' WHERE p.seminar_id=? AND p.id=?').get(eventId,participantId) as Row|undefined;
    if(!row)throw new TaskError('参加者が見つかりません',404);
    const current=publicRow(row);
    // An explicit target state is idempotent: retrying a successful request cannot toggle it back.
    if(current.attended===input.attended)return {participant:current,changed:false};
    if(current.version!==input.expected_version)throw new TaskError('ほかの操作で参加者の情報が変更されています。「最新の状況に更新」で確認し直してください',409);
    if(input.attended&&checkInBlocked(current))throw new TaskError('キャンセル・キャンセル待ちの方は、参加者名簿で受付状態を確認してから出席登録してください',409);
    if(input.attended&&checkInNeedsReceptionConfirmation(current)&&!input.reception_confirmed)throw new TaskError('受付確認待ち・未設定の状態を確認してから出席登録してください',409);
    // Attendance only. Do not invoke general participant writes, mail dispatch, payments or seat allocation.
    db.prepare("UPDATE participants SET attended=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE seminar_id=? AND id=?").run(input.attended?1:0,eventId,participantId);
    return {participant:publicRow(db.prepare(select+' WHERE p.seminar_id=? AND p.id=?').get(eventId,participantId) as Row),changed:true};
  }).immediate();
}
