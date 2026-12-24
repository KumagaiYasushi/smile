import type {NextRequest} from 'next/server';
import {getDb} from '@/lib/db';
import {requireMember,currentUser,privateJson} from '@/lib/auth-server';
import {createEventMailStore} from '@/lib/event-mail';
import {parseId,TaskError} from '@/types/task';
type Context={params:Promise<{id:string;mid:string}>};
async function handle(request:NextRequest,{params}:Context){const denied=await requireMember(request);if(denied)return denied;try{const {id,mid}=await params,event=parseId(id),draft=parseId(mid),actor=(await currentUser())!.id,store=createEventMailStore(getDb());if(request.method==='GET' && request.nextUrl.searchParams.get('check')==='recipients')return privateJson(store.preflight(event,actor,draft));if(request.method==='GET')return privateJson(store.read(event,actor,draft));const body=await request.json();if(request.method==='PATCH')return privateJson(store.save(event,actor,body,draft));if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||!('version'in body))throw new TaskError('削除する下書きの版を確認してください');store.remove(event,actor,draft,body.version);return privateJson({ok:true});}catch(error){return privateJson({error:error instanceof TaskError?error.message:'下書きの処理を完了できませんでした'},error instanceof TaskError?error.status:400);}}
export const GET=handle;export const PATCH=handle;export const DELETE=handle;
