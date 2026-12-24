import type Database from 'better-sqlite3';
import { parseId, TaskError } from '../types/task.ts';
import type { PaymentSnapshot, PaymentHistoryPage } from '../types/participant-payment-history.ts';

export function parseHistoryCursor(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new TaskError('履歴の指定が不正です');
  return parseId(value);
}

function snapshot(raw: string | null): { data: PaymentSnapshot | null; unavailable: boolean } {
  if (raw === null) return { data: null, unavailable: false };
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const input = value as Record<string, unknown>;
    const data: PaymentSnapshot = {};
    let unavailable = false;
    for (const key of ['amount_due', 'paid_amount'] as const) {
      if (!Object.hasOwn(input, key)) continue;
      const amount = input[key];
      if (amount === null || (typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0)) data[key] = amount;
      else unavailable = true;
    }
    if (Object.hasOwn(input, 'payment_status')) {
      if (input.payment_status === 'paid' || input.payment_status === 'unpaid') data.payment_status = input.payment_status;
      else unavailable = true;
    }
    if (Object.hasOwn(input, 'payment_method')) {
      if (input.payment_method === null || input.payment_method === 'bank_transfer' || input.payment_method === 'cash' || input.payment_method === 'other') data.payment_method = input.payment_method;
      else unavailable = true;
    }
    return { data, unavailable };
  } catch { return { data: null, unavailable: true }; }
}

type HistoryRow = { id: number; actor_id: number | null; actor_email: string | null; before_json: string | null; after_json: string; occurred_at: string };

// Read only: no migrations, writes, or reconstruction of missing historical values.
export function readParticipantPaymentHistory(db: Database.Database, seminarId: number, participantId: number, beforeId: number | null = null): PaymentHistoryPage {
  if (beforeId !== null && (!Number.isSafeInteger(beforeId) || beforeId < 1)) throw new TaskError('履歴の指定が不正です');
  const participant = db.prepare('SELECT p.id FROM participants p JOIN seminars s ON s.id=p.seminar_id WHERE p.id=? AND s.id=?').get(participantId, seminarId);
  if (!participant) throw new TaskError('参加者が見つかりません', 404);
  const rows = db.prepare(`SELECT h.id,h.actor_id,u.email AS actor_email,h.before_json,h.after_json,h.occurred_at
    FROM participant_payment_history h LEFT JOIN auth_users u ON u.id=h.actor_id
    WHERE h.seminar_id=? AND h.participant_id=? AND (? IS NULL OR h.id<?)
    ORDER BY h.id DESC LIMIT 51`).all(seminarId, participantId, beforeId, beforeId) as HistoryRow[];
  const visible = rows.slice(0, 50);
  return {
    items: visible.map(row => {
      const before = snapshot(row.before_json), after = snapshot(row.after_json);
      return { id: row.id, occurred_at: row.occurred_at, kind: row.before_json === null ? 'created' : 'updated',
        actor: row.actor_id === null ? null : { id: row.actor_id, email: row.actor_email },
        before: before.data, after: after.data, details_unavailable: before.unavailable || after.unavailable };
    }),
    next_before_id: rows.length > 50 ? visible[visible.length - 1].id : null,
  };
}
