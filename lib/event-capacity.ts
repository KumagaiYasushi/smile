import type Database from 'better-sqlite3';
import { parseEventCapacity } from '../types/event-capacity.ts';
import { TaskError } from '../types/task.ts';

export function saveEventCapacity(db: Database.Database, eventId: number, value: unknown) {
  const capacity = parseEventCapacity(value);
  return db.transaction(() => {
    const current = db.prepare('SELECT capacity FROM seminars WHERE id=?').get(eventId) as { capacity: number | null } | undefined;
    if (!current) throw new TaskError('イベントが見つかりません', 404);
    if (current.capacity !== capacity) db.prepare('UPDATE seminars SET capacity=? WHERE id=?').run(capacity, eventId);
    return { capacity };
  }).immediate();
}
