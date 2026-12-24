import type Database from 'better-sqlite3';
import { parseId, TaskError } from '../types/task.ts';
import { recordedReceptionStatus } from '../types/participant-reception-history.ts';
import type { ReceptionHistoryPage } from '../types/participant-reception-history.ts';

export function parseReceptionHistoryCursor(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new TaskError('履歴の指定が不正です');
  return parseId(value);
}

type HistoryRow = {
  revision: number; changed_at: string; actor_id: number | null; actor_email: string | null;
  before_status: string | null; after_status: string;
};

// Read only: never reconstruct or backfill reception, actors, or missing history.
export function readParticipantReceptionHistory(db: Database.Database, eventId: number, participantId: number, beforeRevision: number | null = null): ReceptionHistoryPage {
  if (beforeRevision !== null && (!Number.isSafeInteger(beforeRevision) || beforeRevision < 1)) throw new TaskError('履歴の指定が不正です');
  return db.transaction(() => {
    const participant = db.prepare('SELECT p.id,p.name FROM participants p JOIN seminars s ON s.id=p.seminar_id WHERE p.id=? AND s.id=?').get(participantId,eventId) as {id:number;name:string}|undefined;
    if (!participant) throw new TaskError('参加者が見つかりません',404);
    const rows=db.prepare(`SELECT h.revision,h.changed_at,h.actor_id,u.email AS actor_email,h.before_status,h.after_status
      FROM participant_reception_history h LEFT JOIN auth_users u ON u.id=h.actor_id
      WHERE h.seminar_id=? AND h.participant_id=? AND (? IS NULL OR h.revision<?)
      ORDER BY h.revision DESC LIMIT 51`).all(eventId,participantId,beforeRevision,beforeRevision) as HistoryRow[];
    const visible=rows.slice(0,50);
    return {
      participant,
      items:visible.map(row=>{
        const before=recordedReceptionStatus(row.before_status),after=recordedReceptionStatus(row.after_status);
        const occurred_at=typeof row.changed_at==='string'&&row.changed_at.trim()&&!Number.isNaN(new Date(row.changed_at).getTime())?row.changed_at:null;
        return {revision:row.revision,occurred_at,
          actor:row.actor_id===null?null:{id:row.actor_id,email:row.actor_email},before,after,
          details_unavailable:(row.before_status!==null&&before===null)||after===null||occurred_at===null};
      }),
      next_before_revision:rows.length>50?visible[visible.length-1].revision:null,
    };
  }).deferred();
}
