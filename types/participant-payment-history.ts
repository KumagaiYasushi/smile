import type { PaymentMethod, PaymentStatus } from './participant.ts';

export type PaymentSnapshot = {
  amount_due?: number | null;
  paid_amount?: number | null;
  payment_status?: PaymentStatus;
  payment_method?: PaymentMethod | null;
};
export type PaymentHistoryEntry = {
  id: number;
  occurred_at: string;
  kind: 'created' | 'updated';
  actor: { id: number; email: string | null } | null;
  before: PaymentSnapshot | null;
  after: PaymentSnapshot | null;
  details_unavailable: boolean;
};
export type PaymentHistoryPage = { items: PaymentHistoryEntry[]; next_before_id: number | null };

export function historyAmount(snapshot: PaymentSnapshot | null, field: 'amount_due' | 'paid_amount') {
  const value = snapshot?.[field];
  if (value === undefined) return '記録なし';
  if (value === null) return field === 'amount_due' ? '未設定' : '未確認';
  return `¥${value.toLocaleString('ja-JP')}`;
}
export function historyDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '日時の記録なし' : date.toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}
