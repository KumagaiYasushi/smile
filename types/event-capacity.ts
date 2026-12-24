import { TaskError } from './task.ts';
import { countReceptionStates } from './participant-reception.ts';
import type { ParticipantReception } from './participant-reception.ts';

export function parseEventCapacity(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new TaskError('定員は0以上の整数で入力してください。空欄は未設定です');
  return value;
}

export function eventCapacitySummary(capacity: number | null, registrationCount: number) {
  parseEventCapacity(capacity);
  if (!Number.isSafeInteger(registrationCount) || registrationCount < 0) throw new TaskError('申込人数が不正です');
  if (capacity === null) return { status: 'unconfigured' as const, remaining: null, excess: 0 };
  const difference = capacity - registrationCount;
  return { status: difference > 0 ? 'available' as const : difference === 0 ? 'full' as const : 'over_capacity' as const,
    remaining: Math.max(0, difference), excess: Math.max(0, -difference) };
}

// Reference display only: this calculation neither allocates seats nor changes registrations.
export function receptionCapacitySummary(capacity: number | null, participants: readonly Pick<ParticipantReception, 'reception_status'>[]) {
  const counts = countReceptionStates(participants);
  return receptionCapacitySummaryFromCounts(capacity, counts);
}

export function receptionCapacitySummaryFromCounts(capacity:number|null, counts:ReturnType<typeof countReceptionStates>) {
  for(const count of Object.values(counts))if(!Number.isSafeInteger(count)||count<0)throw new TaskError('受付状態の人数が不正です');
  const counted = counts.pending + counts.confirmed;
  const summary = eventCapacitySummary(capacity, counted);
  return { ...summary, counts, counted,
    status: capacity !== null && counts.unset > 0 ? 'needs_review' as const : summary.status,
    remaining: counts.unset > 0 ? null : summary.remaining,
  };
}
