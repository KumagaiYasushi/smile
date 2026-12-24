import { RECEPTION_LABELS } from './participant-reception.ts';
import type { ReceptionStatus } from './participant-reception.ts';
import { historyDate } from './participant-payment-history.ts';

export type ReceptionHistoryEntry = {
  revision: number;
  occurred_at: string | null;
  actor: { id: number; email: string | null } | null;
  before: ReceptionStatus | null;
  after: ReceptionStatus | null;
  details_unavailable: boolean;
};
export type ReceptionHistoryPage = {
  participant: { id: number; name: string };
  items: ReceptionHistoryEntry[];
  next_before_revision: number | null;
};

export function recordedReceptionStatus(value: unknown): ReceptionStatus | null {
  return typeof value === 'string' && Object.hasOwn(RECEPTION_LABELS,value) ? value as ReceptionStatus : null;
}
export function receptionHistoryLabel(value: ReceptionStatus | null) {
  return value === null ? '記録なし' : RECEPTION_LABELS[value];
}
export function receptionHistoryDate(value: string | null) {
  return value === null ? '日時の記録なし' : historyDate(value);
}
