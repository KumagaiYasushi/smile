import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { currentUser, requireMember } from '@/lib/auth-server';
import { participantResponse } from '@/lib/participants-server';
import { readParticipantWaitlist, saveWaitlistSettings } from '@/lib/participant-waitlist';
import { parseId, TaskError } from '@/types/task';

type Params={params:Promise<{id:string}>};
export async function GET(request:NextRequest,{params}:Params) {
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(async()=>readParticipantWaitlist(getDb(),parseId((await params).id)));
}
export async function PATCH(request:NextRequest,{params}:Params) {
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(async()=>{
    const actor=await currentUser();if(!actor)throw new TaskError('ログインが必要です',401);
    return saveWaitlistSettings(getDb(),parseId((await params).id),await request.json(),actor.id);
  });
}
