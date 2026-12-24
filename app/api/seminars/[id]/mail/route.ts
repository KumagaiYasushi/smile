import type {NextRequest} from 'next/server';
import {getDb,getSeminarById} from '@/lib/db';
import {requireMember,currentUser,privateJson} from '@/lib/auth-server';
import {createEventMailStore} from '@/lib/event-mail';
import {eventSpeakers} from '@/types/speaker';
import {parseId,TaskError} from '@/types/task';
type Context={params:Promise<{id:string}>};
export async function GET(request:NextRequest,{params}:Context){const denied=await requireMember(request);if(denied)return denied;try{const id=parseId((await params).id),event=getSeminarById(id);if(!event)throw new TaskError('イベントが見つかりません',404);return privateJson(createEventMailStore(getDb()).hub(id,(await currentUser())!.id,eventSpeakers(event).filter(p=>p.role!=='SOCIETY_SUPPORT').map(p=>p.name)));}catch(error){return privateJson({error:error instanceof TaskError?error.message:'メール画面を読み込めませんでした'},error instanceof TaskError?error.status:500);}}
export async function POST(request:NextRequest,{params}:Context){const denied=await requireMember(request);if(denied)return denied;try{return privateJson(createEventMailStore(getDb()).save(parseId((await params).id),(await currentUser())!.id,await request.json()),201);}catch(error){return privateJson({error:error instanceof TaskError?error.message:'下書きを保存できませんでした'},error instanceof TaskError?error.status:400);}}
