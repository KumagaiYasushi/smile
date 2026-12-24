import type {NextRequest} from 'next/server';
import {requireMember,privateJson} from '@/lib/auth-server';
import {TASK_RETIRED_MESSAGE} from '@/types/task-retirement';
// Old URLs cannot restart the retired workflow, including mail and role links.
export async function retiredTaskRoute(request:NextRequest){
  const denied=await requireMember(request);if(denied)return denied;
  return privateJson({error:TASK_RETIRED_MESSAGE,code:'TASK_MANAGEMENT_RETIRED'},410);
}
