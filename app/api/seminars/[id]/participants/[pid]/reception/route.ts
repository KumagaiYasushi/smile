import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { currentUser, requireMember } from '@/lib/auth-server';
import { participantResponse } from '@/lib/participants-server';
import { readParticipantReception, saveParticipantReception } from '@/lib/participant-reception';
import { parseId, TaskError } from '@/types/task';

type Params = { params: Promise<{ id: string; pid: string }> };
export async function GET(request: NextRequest, { params }: Params) {
  const denied = await requireMember(request); if (denied) return denied;
  return participantResponse(async () => {
    const { id, pid } = await params;
    return readParticipantReception(getDb(), parseId(id), parseId(pid));
  });
}
export async function PATCH(request: NextRequest, { params }: Params) {
  const denied = await requireMember(request); if (denied) return denied;
  return participantResponse(async () => {
    const { id, pid } = await params;
    const actor = await currentUser(); if (!actor) throw new TaskError('ログインが必要です', 401);
    return saveParticipantReception(getDb(), parseId(id), parseId(pid), await request.json(), actor.id);
  });
}
