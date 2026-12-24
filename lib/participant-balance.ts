import type { Participant } from '../types/participant.ts';

// Display only: never infer a payment from a fee, flag, or missing amount.
export function paymentDifferenceLabel(participant: Pick<Participant, 'amount_due' | 'paid_amount' | 'payment_status' | 'payment_confirmed_at'>): string {
  if (participant.amount_due === null) return '差額：請求額未設定';
  if (participant.paid_amount === null || participant.payment_status !== 'paid' || !participant.payment_confirmed_at) return '差額：入金額未確認';
  const difference = participant.amount_due - participant.paid_amount;
  if (difference > 0) return `不足：¥${difference.toLocaleString('ja-JP')}`;
  if (difference < 0) return `過入金：¥${(-difference).toLocaleString('ja-JP')}`;
  return '差額なし（¥0）';
}
