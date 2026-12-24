import { receptionLabel } from '@/types/participant-reception';
import type { ReceptionStatus } from '@/types/participant-reception';

export const receptionAppearance = {
  pending: { badge: 'border-amber-300 bg-amber-100 text-amber-950', card: 'border-amber-200 bg-amber-50 text-amber-950', accent: 'border-l-amber-400' },
  confirmed: { badge: 'border-emerald-300 bg-emerald-100 text-emerald-950', card: 'border-emerald-200 bg-emerald-50 text-emerald-950', accent: 'border-l-emerald-500' },
  cancelled: { badge: 'border-slate-400 bg-slate-200 text-slate-800', card: 'border-slate-300 bg-slate-100 text-slate-800', accent: 'border-l-slate-400' },
  waitlisted: { badge: 'border-sky-300 bg-sky-100 text-sky-950', card: 'border-sky-200 bg-sky-50 text-sky-950', accent: 'border-l-sky-400' },
  unset: { badge: 'border-violet-300 bg-violet-100 text-violet-950', card: 'border-violet-200 bg-violet-50 text-violet-950', accent: 'border-l-violet-400' },
};

export default function ParticipantReceptionBadge({ status }: { status: ReceptionStatus | null }) {
  return <span data-reception-badge className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${receptionAppearance[status ?? 'unset'].badge}`}>
    <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
    <span>{receptionLabel(status)}</span>
  </span>;
}
