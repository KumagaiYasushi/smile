import {processParticipantMail} from '@/lib/participant-mail-server';
import { NextRequest } from 'next/server';
import { getParticipantsBySeminar, createParticipant, getSeminarById, getParticipantById } from '@/lib/db';
import { currentUser, requireMember } from '@/lib/auth-server';
import { participantResponse } from '@/lib/participants-server';
import { parseParticipant } from '@/types/participant';
import { parseInitialReception } from '@/types/participant-reception';
import { TaskError, parseId } from '@/types/task';

type Params = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, { params }: Params) {
  const denied = await requireMember(request); if (denied) return denied;
  return participantResponse(async () => {
    const id = parseId((await params).id);
    if (!getSeminarById(id)) throw new TaskError('イベントが見つかりません', 404);
    return getParticipantsBySeminar(id);
  });
}
export async function POST(request: NextRequest, { params }: Params) {
  const denied = await requireMember(request); if (denied) return denied;
  return participantResponse(async () => {
    const id = parseId((await params).id);
    if (!getSeminarById(id)) throw new TaskError('イベントが見つかりません', 404);
    const actor = await currentUser(); if (!actor) throw new TaskError('ログインが必要です', 401);
    const body=await request.json();
    if (!body||typeof body!=='object'||Array.isArray(body)) throw new TaskError('参加者の入力形式が不正です');
    const {initial_reception,...fields}=body;
    const initial=parseInitialReception(initial_reception);
    const created=createParticipant({ seminar_id: id, ...parseParticipant(fields) }, actor.id, initial);
    if (initial!=='waitlisted') await processParticipantMail(id);
    return getParticipantById(created.id);
  }, 201);
}
