import { TaskError } from './task.ts';

export const RECEPTION_LABELS = {
  pending: '受付確認待ち',
  confirmed: '受付確定',
  cancelled: 'キャンセル',
  waitlisted: 'キャンセル待ち',
} as const;
export type ReceptionStatus = keyof typeof RECEPTION_LABELS;
export type ParticipantReception = { reception_status: ReceptionStatus | null; reception_revision: number };
export function countReceptionStates(participants: readonly Pick<ParticipantReception, 'reception_status'>[]) {
  const counts = { pending: 0, confirmed: 0, cancelled: 0, unset: 0, waitlisted: 0 };
  for (const participant of participants) {
    const status = participant.reception_status;
    if (status == null) counts.unset++;
    else if (typeof status === 'string' && Object.hasOwn(RECEPTION_LABELS, status)) counts[status]++;
    else throw new TaskError('受付状態を確認してください');
  }
  return counts;
}
export type InitialReception = 'pending' | 'waitlisted';
export function parseInitialReception(value: unknown): InitialReception {
  if (value === undefined) return 'pending';
  if (value !== 'pending' && value !== 'waitlisted') throw new TaskError('登録先は通常の申込かキャンセル待ちを選択してください');
  return value;
}
export function receptionLabel(status: ReceptionStatus | null) {
  return status === null ? '未設定（既存の申込）' : RECEPTION_LABELS[status];
}
export function parseReceptionChange(value: unknown): { status: ReceptionStatus; expected_revision: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TaskError('受付状態の入力形式が不正です');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== 2 || !Object.hasOwn(input, 'status') || !Object.hasOwn(input, 'expected_revision')) throw new TaskError('受付状態と更新番号だけを指定してください');
  if (typeof input.status !== 'string' || !Object.hasOwn(RECEPTION_LABELS, input.status)) throw new TaskError('受付状態を選択してください');
  if (typeof input.expected_revision !== 'number' || !Number.isSafeInteger(input.expected_revision) || input.expected_revision < 0 || input.expected_revision >= Number.MAX_SAFE_INTEGER) throw new TaskError('受付状態の更新番号が不正です');
  return { status: input.status as ReceptionStatus, expected_revision: input.expected_revision };
}
