import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { requireMember } from '@/lib/auth-server';
import { participantResponse } from '@/lib/participants-server';
import { parseHistoryCursor, readParticipantPaymentHistory } from '@/lib/participant-payment-history';
import { parseId, TaskError } from '@/types/task';

type Params = { params: Promise<{ id: string; pid: string }> };
export async function GET(request: NextRequest, { params }: Params) {
  const denied = await requireMember(request); if (denied) return denied;
  return participantResponse(async () => {
    const { id, pid } = await params;
    if (request.nextUrl.searchParams.getAll('before').length > 1) throw new TaskError('履歴の指定が不正です');
    return readParticipantPaymentHistory(getDb(), parseId(id), parseId(pid), parseHistoryCursor(request.nextUrl.searchParams.get('before')));
  });
}
