import {onlyParticipantKanaChanged} from '@/types/participant-kana';
import {parseParticipant} from '@/types/participant';
import {processParticipantMail} from '@/lib/participant-mail-server';
import { NextRequest } from 'next/server';
import { getParticipantById, updateParticipant, deleteParticipant } from '@/lib/db';
import { currentUser, requireMember } from '@/lib/auth-server';
import { participantResponse } from '@/lib/participants-server';
import { TaskError, parseId } from '@/types/task';

type Params = { params: Promise<{ id: string; pid: string }> };
async function scopedParticipant(params: Params['params']) {
  const { id, pid } = await params;
  const participant = getParticipantById(parseId(pid));
  if (!participant || participant.seminar_id !== parseId(id)) throw new TaskError('参加者が見つかりません', 404);
  return participant;
}
export async function GET(request: NextRequest, { params }: Params) {
  const denied = await requireMember(request); if (denied) return denied;
  return participantResponse(() => scopedParticipant(params));
}
export async function PATCH(request: NextRequest, { params }: Params) {
  const denied = await requireMember(request); if (denied) return denied;
  return participantResponse(async () => {
    const participant = await scopedParticipant(params);
    const actor = await currentUser(); if (!actor) throw new TaskError('ログインが必要です', 401);
    const body=await request.json();if(!body||typeof body!=='object'||Array.isArray(body))throw new TaskError('参加者の入力形式が不正です');
    const {expected_name_kana,...input}=body,parsed=parseParticipant(input,participant);
    if(Object.hasOwn(input,'name_kana')){if(typeof expected_name_kana!=='string'||expected_name_kana.length>200)throw new TaskError('読み方の確認情報がありません。名簿を読み直してください',409);if(expected_name_kana!==(participant.name_kana??'')&&parsed.name_kana!==(participant.name_kana??''))throw new TaskError('ほかの操作で読み方が変更されています。名簿を読み直して確認してください',409);}
    else if(expected_name_kana!==undefined)throw new TaskError('読み方の入力を確認してください');
    const onlyKana=onlyParticipantKanaChanged(participant,parsed);
    const updated = updateParticipant(participant.id, input, actor.id);
    if (!updated) throw new TaskError('参加者が見つかりません', 404);
    if(!onlyKana&&updated.reception_status!=='waitlisted')await processParticipantMail(participant.seminar_id);
    return getParticipantById(participant.id);
  });
}
export async function DELETE(request: NextRequest, { params }: Params) {
  const denied = await requireMember(request); if (denied) return denied;
  return participantResponse(async () => {
    const participant = await scopedParticipant(params);
    if (!deleteParticipant(participant.id)) throw new TaskError('参加者が見つかりません', 404);
    return { success: true };
  });
}
