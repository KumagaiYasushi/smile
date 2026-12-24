import type { Participant } from '../types/participant.ts';
import { RECEPTION_LABELS } from '../types/participant-reception.ts';
import { participantPaymentLabel } from './participant-sort.ts';

export const RECEPTION_FILTER_OPTIONS = {
  all: 'すべて',
  pending: RECEPTION_LABELS.pending,
  confirmed: RECEPTION_LABELS.confirmed,
  waitlisted: RECEPTION_LABELS.waitlisted,
  cancelled: RECEPTION_LABELS.cancelled,
  unset: '未設定',
} as const;
export const PAYMENT_FILTER_OPTIONS = {
  all: 'すべて', unpaid: '未入金', pending: '入金確認待ち', paid: '入金済',
} as const;
export const ATTENDANCE_FILTER_OPTIONS = {
  all: 'すべて', unconfirmed: '未確認', attended: '出席',
} as const;
export type ParticipantFilters = {
  reception: keyof typeof RECEPTION_FILTER_OPTIONS;
  payment: keyof typeof PAYMENT_FILTER_OPTIONS;
  attendance: keyof typeof ATTENDANCE_FILTER_OPTIONS;
};
export const DEFAULT_PARTICIPANT_FILTERS: Readonly<ParticipantFilters> = Object.freeze({
  reception: 'all', payment: 'all', attendance: 'all',
});

type FilterableParticipant = Pick<Participant, 'reception_status' | 'payment_status' | 'payment_confirmed_at' | 'attended'>;

export function filterParticipants<T extends FilterableParticipant>(participants: readonly T[], filters: ParticipantFilters): T[] {
  return participants.filter(participant =>
    (filters.reception === 'all' || (participant.reception_status ?? 'unset') === filters.reception)
    && (filters.payment === 'all' || participantPaymentLabel(participant) === PAYMENT_FILTER_OPTIONS[filters.payment])
    && (filters.attendance === 'all' || (participant.attended ? 'attended' : 'unconfirmed') === filters.attendance),
  );
}
