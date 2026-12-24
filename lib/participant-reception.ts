import type Database from 'better-sqlite3';
import { TaskError } from '../types/task.ts';
import { parseReceptionChange, countReceptionStates, parseInitialReception } from '../types/participant-reception.ts';
import type { ParticipantReception, ReceptionStatus } from '../types/participant-reception.ts';
import { initWaitlistSchema, requireWaitlistEnabled, waitlistHead } from './participant-waitlist.ts';

export function initParticipantReceptionSchema(db: Database.Database) {
  // No backfill: payment, attendance and capacity cannot establish a historical reception state.
  db.transaction(() => {
    // SQLite CHECK constraints require rebuilding these two isolated tables.
    // Copy values exactly; no other table refers to them, and no historical row is backfilled.
    for (const table of ['participant_reception','participant_reception_history']) {
      const definition=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as {sql:string}|undefined;
      if (!definition || definition.sql.includes("'waitlisted'")) continue;
      const expected=table==='participant_reception'
        ? ['participant_id','seminar_id','status','revision','changed_by','changed_at']
        : ['participant_id','seminar_id','revision','actor_id','before_status','after_status','changed_at'];
      const columns=db.prepare(`PRAGMA table_info(${table})`).all() as {name:string}[];
      if (columns.length!==expected.length||columns.some(column=>!expected.includes(column.name))) throw new TaskError('受付データの形式を確認してください。移行は行っていません。',500);
      for (const other of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {name:string}[]) {
        const refs=db.prepare(`PRAGMA foreign_key_list("${other.name.replaceAll('"','""')}")`).all() as {table:string}[];
        if (refs.some(ref=>ref.table===table)) throw new TaskError('受付データへの参照を確認してください。移行は行っていません。',500);
      }
      const extras=db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL").all(table) as {sql:string}[];
      const temporary=table+'_waitlist_migration';
      const body=definition.sql.indexOf('(');
      if(body<0)throw new TaskError('受付データの制約を確認してください。移行は行っていません。',500);
      const create=('CREATE TABLE '+temporary+' '+definition.sql.slice(body)).replaceAll("'pending','confirmed','cancelled'","'pending','confirmed','cancelled','waitlisted'");
      if (!create.includes("'waitlisted'")) throw new TaskError('受付データの制約を確認してください。移行は行っていません。',500);
      db.exec(create);
      const names=expected.join(',');
      db.exec(`INSERT INTO ${temporary}(${names}) SELECT ${names} FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${temporary} RENAME TO ${table};`);
      for (const extra of extras) db.exec(extra.sql);
    }
    db.exec(`
    CREATE TABLE IF NOT EXISTS participant_reception (
      participant_id INTEGER PRIMARY KEY REFERENCES participants(id) ON DELETE CASCADE,
      seminar_id INTEGER NOT NULL REFERENCES seminars(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('pending','confirmed','cancelled','waitlisted')),
      revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>0 AND revision<=9007199254740991),
      changed_by INTEGER,
      changed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS participant_reception_history (
      participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
      seminar_id INTEGER NOT NULL REFERENCES seminars(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>0 AND revision<=9007199254740991),
      actor_id INTEGER,
      before_status TEXT CHECK(before_status IN ('pending','confirmed','cancelled','waitlisted')),
      after_status TEXT NOT NULL CHECK(after_status IN ('pending','confirmed','cancelled','waitlisted')),
      changed_at TEXT NOT NULL,
      PRIMARY KEY(participant_id,revision)
    );
    `);
    initWaitlistSchema(db);
  }).immediate();
}

export function readParticipantReception(db: Database.Database, eventId: number, participantId: number): ParticipantReception {
  const row = db.prepare(`SELECT r.status AS reception_status, COALESCE(r.revision,0) AS reception_revision
    FROM participants p JOIN seminars s ON s.id=p.seminar_id
    LEFT JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=p.seminar_id
    WHERE p.id=? AND p.seminar_id=?`).get(participantId, eventId) as ParticipantReception | undefined;
  if (!row) throw new TaskError('参加者が見つかりません', 404);
  return row;
}

function writeReception(db: Database.Database, eventId: number, participantId: number, status: ReceptionStatus, current: ParticipantReception, actorId: number | null): ParticipantReception {
  const revision = current.reception_revision + 1, changedAt = new Date().toISOString();
  if (status==='waitlisted'&&current.reception_status!=='waitlisted') {
    db.prepare('INSERT INTO participant_waitlist_entries(seminar_id,participant_id,joined_at,joined_by) VALUES(?,?,?,?)').run(eventId,participantId,changedAt,actorId);
  } else if (current.reception_status==='waitlisted'&&status!=='waitlisted') {
    const closed=db.prepare('UPDATE participant_waitlist_entries SET left_at=?,left_by=? WHERE participant_id=? AND seminar_id=? AND left_at IS NULL').run(changedAt,actorId,participantId,eventId);
    if (closed.changes!==1) throw new TaskError('キャンセル待ちの記録を確認してください',409);
  }
  db.prepare(`INSERT INTO participant_reception(participant_id,seminar_id,status,revision,changed_by,changed_at)
    VALUES(?,?,?,?,?,?) ON CONFLICT(participant_id) DO UPDATE SET status=excluded.status,revision=excluded.revision,changed_by=excluded.changed_by,changed_at=excluded.changed_at`)
    .run(participantId, eventId, status, revision, actorId, changedAt);
  db.prepare(`INSERT INTO participant_reception_history(participant_id,seminar_id,revision,actor_id,before_status,after_status,changed_at)
    VALUES(?,?,?,?,?,?,?)`).run(participantId, eventId, revision, actorId, current.reception_status, status, changedAt);
  return { reception_status: status, reception_revision: revision };
}

// Both callers hold the existing IMMEDIATE write transaction, so capacity and reception
// are checked against the latest committed state before any new seat is consumed.
function requireAdditionalSeat(db: Database.Database, eventId: number, participantId: number, requireResolvedOthers: boolean, promoting = false) {
  const event = db.prepare('SELECT capacity FROM seminars WHERE id=?').get(eventId) as { capacity: number | null } | undefined;
  if (!event) throw new TaskError('イベントが見つかりません', 404);
  if (requireResolvedOthers&&!promoting&&waitlistHead(db,eventId)) throw new TaskError('キャンセル待ちの参加者がいます。先頭候補の繰り上げを先に確認してください。',409);
  if (event.capacity === null) return; // A missing limit is not inferred from venue capacity or fees.
  const others = db.prepare(`SELECT r.status AS reception_status FROM participants p
    LEFT JOIN participant_reception r ON r.participant_id=p.id AND r.seminar_id=p.seminar_id
    WHERE p.seminar_id=? AND p.id<>?`).all(eventId, participantId) as Pick<ParticipantReception, 'reception_status'>[];
  const counts = countReceptionStates(others);
  if (requireResolvedOthers && counts.unset > 0) throw new TaskError('受付状態が未設定の申込があります。先に既存の申込の受付状態を確認してください。', 409);
  if (counts.pending + counts.confirmed >= event.capacity) throw new TaskError('定員に達しているため、受付確認待ち・受付確定として保存できません。定員と受付状態を確認してください。', 409);
}

// Called only within createParticipant's transaction, including synthetic verification seeding.
export function createPendingReception(db: Database.Database, eventId: number, participantId: number, actorId: number | null, initial: unknown = 'pending') {
  const status=parseInitialReception(initial);
  if (status==='waitlisted') requireWaitlistEnabled(db,eventId);
  else requireAdditionalSeat(db, eventId, participantId, true);
  return writeReception(db, eventId, participantId, status, { reception_status: null, reception_revision: 0 }, actorId);
}

export function saveParticipantReception(db: Database.Database, eventId: number, participantId: number, value: unknown, actorId: number) {
  const input = parseReceptionChange(value);
  return db.transaction(() => {
    const current = readParticipantReception(db, eventId, participantId);
    if (!actorId || !db.prepare('SELECT id FROM auth_users WHERE id=? AND active=1').get(actorId)) throw new TaskError('有効な運営メンバーのログインが必要です', 403);
    if (current.reception_revision !== input.expected_revision) throw new TaskError('ほかの操作で受付状態が変更されています。画面を再読み込みして確認してください。', 409);
    if (current.reception_status === input.status) return current;
    if (input.status==='waitlisted') requireWaitlistEnabled(db,eventId);
    else if (current.reception_status==='waitlisted'&&input.status!=='cancelled') {
      requireWaitlistEnabled(db,eventId);
      if (input.status!=='confirmed') throw new TaskError('キャンセル待ちからの繰り上げは受付確定を選択してください',409);
      if (waitlistHead(db,eventId)?.participant_id!==participantId) throw new TaskError('先頭候補から順に繰り上げてください',409);
      const event=db.prepare('SELECT capacity FROM seminars WHERE id=?').get(eventId) as {capacity:number|null};
      if (event.capacity===null) throw new TaskError('定員を設定してから繰り上げてください',409);
      requireAdditionalSeat(db,eventId,participantId,true,true);
    } else if (input.status !== 'cancelled' && current.reception_status !== 'pending' && current.reception_status !== 'confirmed') {
      // Legacy unknown registrations can be resolved one at a time; a new booking
      // or return from cancellation waits until other unknown registrations are resolved.
      requireAdditionalSeat(db, eventId, participantId, current.reception_status !== null);
    }
    return writeReception(db, eventId, participantId, input.status, current, actorId);
  }).immediate();
}
