import type Database from 'better-sqlite3';
import { TaskError } from '../types/task.ts';

export function initWaitlistSchema(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS event_waitlist_settings (
    seminar_id INTEGER PRIMARY KEY REFERENCES seminars(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), revision INTEGER NOT NULL,
    changed_by INTEGER, changed_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS event_waitlist_settings_history (
    seminar_id INTEGER NOT NULL REFERENCES seminars(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, actor_id INTEGER NOT NULL,
    before_enabled INTEGER CHECK(before_enabled IN (0,1)), after_enabled INTEGER NOT NULL CHECK(after_enabled IN (0,1)),
    changed_at TEXT NOT NULL, PRIMARY KEY(seminar_id,revision)
  );
  CREATE TABLE IF NOT EXISTS participant_waitlist_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    seminar_id INTEGER NOT NULL REFERENCES seminars(id) ON DELETE CASCADE,
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    joined_at TEXT NOT NULL, joined_by INTEGER,
    left_at TEXT, left_by INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS participant_waitlist_active ON participant_waitlist_entries(participant_id) WHERE left_at IS NULL;
  CREATE INDEX IF NOT EXISTS participant_waitlist_order ON participant_waitlist_entries(seminar_id,id) WHERE left_at IS NULL;`);
}

function eventExists(db: Database.Database, eventId: number) {
  if (!db.prepare('SELECT id FROM seminars WHERE id=?').get(eventId)) throw new TaskError('イベントが見つかりません',404);
}
export function requireWaitlistEnabled(db: Database.Database, eventId: number) {
  const setting=db.prepare('SELECT enabled FROM event_waitlist_settings WHERE seminar_id=?').get(eventId) as {enabled:number}|undefined;
  if (!setting?.enabled) throw new TaskError('このイベントのキャンセル待ちは無効です。イベントの設定を確認してください。',409);
}
export function waitlistHead(db: Database.Database, eventId: number) {
  return db.prepare(`SELECT w.id,w.participant_id FROM participant_waitlist_entries w
    JOIN participants p ON p.id=w.participant_id AND p.seminar_id=w.seminar_id
    JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=p.seminar_id AND r.status='waitlisted'
    WHERE w.seminar_id=? AND w.left_at IS NULL ORDER BY w.id LIMIT 1`).get(eventId) as {id:number;participant_id:number}|undefined;
}
export function readParticipantWaitlist(db: Database.Database, eventId: number) {
  eventExists(db,eventId);
  const setting=db.prepare('SELECT enabled,revision FROM event_waitlist_settings WHERE seminar_id=?').get(eventId) as {enabled:number;revision:number}|undefined;
  const entries=db.prepare(`SELECT w.id,w.participant_id,p.name,w.joined_at,r.revision AS reception_revision
    FROM participant_waitlist_entries w JOIN participants p ON p.id=w.participant_id AND p.seminar_id=w.seminar_id
    JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=p.seminar_id AND r.status='waitlisted'
    WHERE w.seminar_id=? AND w.left_at IS NULL ORDER BY w.id`).all(eventId) as {id:number;participant_id:number;name:string;joined_at:string;reception_revision:number}[];
  return {enabled:Boolean(setting?.enabled),revision:setting?.revision??0,entries};
}
export function saveWaitlistSettings(db: Database.Database, eventId: number, value: unknown, actorId: number) {
  if (!value||typeof value!=='object'||Array.isArray(value)) throw new TaskError('キャンセル待ち設定の入力形式が不正です');
  const input=value as Record<string,unknown>;
  if (Object.keys(input).length!==2||typeof input.enabled!=='boolean'||!Object.hasOwn(input,'expected_revision')||typeof input.expected_revision!=='number'||!Number.isSafeInteger(input.expected_revision)||input.expected_revision<0||input.expected_revision>=Number.MAX_SAFE_INTEGER) throw new TaskError('キャンセル待ちの有効・無効と更新番号を指定してください');
  return db.transaction(()=>{
    const current=readParticipantWaitlist(db,eventId);
    if (!db.prepare('SELECT id FROM auth_users WHERE id=? AND active=1').get(actorId)) throw new TaskError('有効な運営メンバーのログインが必要です',403);
    if (current.revision!==input.expected_revision) throw new TaskError('キャンセル待ち設定が更新されています。再読み込みして確認してください。',409);
    if (current.enabled===input.enabled) return current;
    if (!input.enabled&&current.entries.length>0) throw new TaskError('キャンセル待ちの参加者がいるため無効にできません。待機者の対応を先に確認してください。',409);
    const revision=current.revision+1,now=new Date().toISOString(),enabled=input.enabled?1:0;
    db.prepare(`INSERT INTO event_waitlist_settings(seminar_id,enabled,revision,changed_by,changed_at) VALUES(?,?,?,?,?)
      ON CONFLICT(seminar_id) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision,changed_by=excluded.changed_by,changed_at=excluded.changed_at`).run(eventId,enabled,revision,actorId,now);
    db.prepare('INSERT INTO event_waitlist_settings_history(seminar_id,revision,actor_id,before_enabled,after_enabled,changed_at) VALUES(?,?,?,?,?,?)').run(eventId,revision,actorId,current.enabled?1:0,enabled,now);
    return readParticipantWaitlist(db,eventId);
  }).immediate();
}
