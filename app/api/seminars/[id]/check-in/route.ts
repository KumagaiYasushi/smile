import {NextRequest} from 'next/server';
import {requireMember} from '@/lib/auth-server';
import {participantResponse} from '@/lib/participants-server';
import {getDb} from '@/lib/db';
import {readCheckIn} from '@/lib/check-in';
import {parseId} from '@/types/task';
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(async()=>readCheckIn(getDb(),parseId((await params).id)));
}
