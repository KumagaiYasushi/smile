import type Database from 'better-sqlite3';
import { TaskError, parseVersion } from '../types/task.ts';
import { parseEventMailFields } from '../types/event-mail.ts';
import type { EventMailDraft, EventMailFields, EventMailHub } from '../types/event-mail.ts';
export function createEventMailStore(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS event_mail_drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,seminar_id INTEGER NOT NULL REFERENCES seminars(id) ON DELETE CASCADE,
    actor_id INTEGER NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,fields_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL);`);
  const exists=(table:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  function scope(event:number,actor:number){if(!db.prepare('SELECT id FROM auth_users WHERE id=? AND active=1').get(actor))throw new TaskError('有効な運営アカウントでログインしてください',403);if(!db.prepare('SELECT id FROM seminars WHERE id=?').get(event))throw new TaskError('イベントが見つかりません',404);}
  function read(event:number,actor:number,id:number):EventMailDraft{scope(event,actor);const row=db.prepare('SELECT * FROM event_mail_drafts WHERE id=? AND seminar_id=? AND actor_id=?').get(id,event,actor) as {id:number;fields_json:string;version:number;updated_at:string}|undefined;if(!row)throw new TaskError('自分の下書きが見つかりません',404);return{...JSON.parse(row.fields_json),id:row.id,version:row.version,updated_at:row.updated_at};}
  function eligible(event:number,p:EventMailFields){
    if(p.recipients){
      const reception=exists('participant_reception')?'LEFT JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=p.seminar_id':'';
      const state=reception?"AND COALESCE(r.status,'unset') NOT IN ('cancelled','waitlisted')":'';
      const rows=p.recipient_type==='participant'?db.prepare(`SELECT p.id FROM participants p ${reception} WHERE p.seminar_id=? AND p.payment_status='paid' ${state}`).all(event):exists('society_members')?db.prepare('SELECT id FROM society_members WHERE active=1').all():[];
      const ids=new Set((rows as {id:number}[]).map(r=>r.id));
      if(p.recipients.some(r=>!ids.has(r.id)))throw new TaskError('一括宛先に現在の対象外の人が含まれています。最新情報を取得し、対象を確認して選び直してください。',409);
      return;
    }
    if(p.recipient_id===null)return;
    if(p.recipient_type==='participant'){
      const reception=exists('participant_reception')?'LEFT JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=p.seminar_id':'';
      const state=reception?"AND COALESCE(r.status,'unset') NOT IN ('cancelled','waitlisted')":'';
      if(!db.prepare(`SELECT p.id FROM participants p ${reception} WHERE p.id=? AND p.seminar_id=? AND p.payment_status='paid' ${state}`).get(p.recipient_id,event))throw new TaskError('宛先候補は入金済みでキャンセル・キャンセル待ち以外の参加者です。一覧を更新して選び直してください。',409);
    } else if(p.recipient_type==='member'&&(!exists('society_members')||!db.prepare('SELECT id FROM society_members WHERE id=? AND active=1').get(p.recipient_id)))throw new TaskError('利用中の研究会メンバーから宛先候補を選び直してください。',409);
  }
  return {
    read,
    preflight(event:number, actor:number, id:number) {
      return db.transaction(() => {
        const draft = read(event, actor, id);
        const recipients = draft.recipients ?? (draft.recipient_id === null ? [] : [
          {id:draft.recipient_id, name:draft.recipient_name, to:draft.to}
        ]);
        const issues: {id:number; name:string; reasons:string[]}[] = [];
        if (draft.recipient_type === 'participant') {
          const reception = exists('participant_reception');
          const query = db.prepare(`SELECT p.payment_status, ${reception ? 'r.status' : 'NULL'} AS reception
            FROM participants p ${reception ? 'LEFT JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=p.seminar_id' : ''}
            WHERE p.seminar_id=? AND p.id=?`);
          for (const {id,name} of recipients) {
            const person = query.get(event,id) as {payment_status:string; reception:string|null}|undefined;
            const reasons = [];
            if (!person) reasons.push('このイベントの参加者名簿に見つかりません');
            else {
              if (person.payment_status !== 'paid') reasons.push('入金済みではありません');
              if (person.reception === 'cancelled') reasons.push('受付がキャンセル済みです');
              if (person.reception === 'waitlisted') reasons.push('キャンセル待ちです');
            }
            if (reasons.length) issues.push({id,name,reasons});
          }
        } else if (draft.recipient_type === 'member') {
          const query = exists('society_members') ? db.prepare('SELECT active FROM society_members WHERE id=?') : null;
          for (const {id,name} of recipients) {
            const member = query?.get(id) as {active:number}|undefined;
            if (member?.active !== 1) issues.push({id,name,reasons:[member ? 'メンバーの利用が停止されています' : 'メンバー名簿に見つかりません']});
          }
        }
        return {version:draft.version, checked:recipients.length, issues};
      })();
    },
    hub(event:number,actor:number,lecturers:string[]=[]):EventMailHub{scope(event,actor);const info=db.prepare('SELECT name,dates,venue FROM seminars WHERE id=?').get(event) as {name:string;dates:string;venue:string};
      const reception=exists('participant_reception'),receipts=exists('participant_receipts');
      const people=db.prepare(`SELECT p.id,p.name,p.email,p.payment_status,${reception?'r.status':"'unset'"} AS reception,${receipts?'EXISTS(SELECT 1 FROM participant_receipts s WHERE s.participant_id=p.id AND s.seminar_id=p.seminar_id)':'0'} AS receipt FROM participants p ${reception?'LEFT JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=p.seminar_id':''} WHERE p.seminar_id=? ORDER BY p.id LIMIT 5001`).all(event) as {id:number;name:string;email:string;payment_status:string;reception:string|null;receipt:number}[];
      const members=exists('society_members')?db.prepare('SELECT id,name,role FROM society_members WHERE active=1 ORDER BY role,name,id LIMIT 5001').all() as EventMailHub['members']:[];
      const automatic=exists('participant_mail_settings')?db.prepare('SELECT enabled FROM participant_mail_settings WHERE seminar_id=?').get(event) as {enabled:number}|undefined:undefined;
      const drafts=db.prepare('SELECT id FROM event_mail_drafts WHERE seminar_id=? AND actor_id=? ORDER BY updated_at DESC,id DESC LIMIT 100').all(event,actor) as {id:number}[];
      return{event:{name:info.name,dates:JSON.parse(info.dates),venue:info.venue||''},lecturers:[...new Set(lecturers.filter(Boolean))],people:people.slice(0,5000).map(p=>({id:p.id,name:p.name,email:p.email||'',eligible:p.payment_status==='paid'&&!['cancelled','waitlisted'].includes(p.reception||''),receipt:!!p.receipt})),members:members.slice(0,5000),limited:people.length>5000||members.length>5000,automatic_enabled:!!automatic?.enabled,drafts:drafts.map(p=>read(event,actor,p.id))};
    },
    save(event:number,actor:number,value:unknown,id?:number){return db.transaction(()=>{
      scope(event,actor);if(!value||typeof value!=='object'||Array.isArray(value))throw new TaskError('下書きの形式が不正です');const {version,...fields}=value as Record<string,unknown>;const parsed=parseEventMailFields(fields);eligible(event,parsed);
      if(id){const current=read(event,actor,id);if(parseVersion(version)!==current.version)throw new TaskError('別の操作で下書きが更新されています。入力を控えてから最新の下書きを開き直してください。',409);if(JSON.stringify(parsed)===JSON.stringify(parseEventMailFields(currentFields(current))))return current;db.prepare('UPDATE event_mail_drafts SET fields_json=?,version=version+1,updated_at=? WHERE id=?').run(JSON.stringify(parsed),new Date().toISOString(),id);}
      else {if(version!==undefined)throw new TaskError('新規下書きの版は指定しないでください');if((db.prepare('SELECT count(*) n FROM event_mail_drafts WHERE seminar_id=? AND actor_id=?').get(event,actor) as {n:number}).n>=100)throw new TaskError('自分の下書きはイベントごとに100件までです。不要な下書きを整理してください',409);id=Number(db.prepare('INSERT INTO event_mail_drafts(seminar_id,actor_id,fields_json,updated_at) VALUES(?,?,?,?)').run(event,actor,JSON.stringify(parsed),new Date().toISOString()).lastInsertRowid);}
      return read(event,actor,id);
    }).immediate();},
    remove(event:number,actor:number,id:number,version:unknown){db.transaction(()=>{const row=read(event,actor,id);if(parseVersion(version)!==row.version)throw new TaskError('下書きが更新されています。最新の内容を確認してください',409);db.prepare('DELETE FROM event_mail_drafts WHERE id=?').run(id);}).immediate();}
  };
}
export function currentFields(draft:EventMailDraft):EventMailFields{const {id,version,updated_at,...fields}=draft;void id;void version;void updated_at;return fields;}
