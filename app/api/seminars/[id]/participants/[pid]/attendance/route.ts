import {NextRequest} from 'next/server';
import {currentUser,requireMember} from '@/lib/auth-server';
import {participantResponse} from '@/lib/participants-server';
import {getDb} from '@/lib/db';
import {saveCheckIn} from '@/lib/check-in';
import {parseId,TaskError} from '@/types/task';
export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string;pid:string}>}){
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(async()=>{
    const {id,pid}=await params,text=await request.text();if(Buffer.byteLength(text)>2048)throw new TaskError('入力が長すぎます',413);
    return saveCheckIn(getDb(),parseId(id),parseId(pid),JSON.parse(text),(await currentUser())!.id);
  });
}
