import {NextRequest} from 'next/server';
import {requireMember,currentUser} from '@/lib/auth-server';
import {participantResponse} from '@/lib/participants-server';
import {getDb} from '@/lib/db';
import {saveParticipantKana} from '@/lib/participant-kana';
import {parseId,TaskError} from '@/types/task';
export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string;pid:string}>}){
  const denied=await requireMember(request);if(denied)return denied;
  return participantResponse(async()=>{const {id,pid}=await params,text=await request.text();if(Buffer.byteLength(text)>4096)throw new TaskError('入力が長すぎます',413);return saveParticipantKana(getDb(),parseId(id),parseId(pid),JSON.parse(text),(await currentUser())!.id);});
}
