import {NextRequest} from 'next/server';
import {requireMember} from '@/lib/auth-server';
import {participantResponse} from '@/lib/participants-server';
import {getDb} from '@/lib/db';
import {readEventStatuses} from '@/lib/event-status';
export async function GET(request:NextRequest){
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(()=>readEventStatuses(getDb()));
}
