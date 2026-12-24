import assert from 'node:assert/strict';
import {createTaskStore} from '../lib/tasks.ts';
export async function keepSchedule(client,eventId,dates){const preview=(await(await client.request(`/api/seminars/${eventId}/schedule-preview`,'POST',{dates,base_date:null})).json()).preview;return client.request(`/api/seminars/${eventId}/reschedule`,'POST',{dates,base_date:preview.base_date,preview_token:preview.preview_token,decisions:[]});}
export async function smokeReschedule(client,db){
 const json=async(...args)=>(await client.request(...args)).json();
 const event=await json('/api/seminars','POST',{name:'架空の開催日変更',occurrence_type:'MULTIPLE',dates:['2027-01-01'],venue:'original'},201);
 try{
  const actor=(await json('/api/auth/me')).user.id,root=`/api/seminars/${event.id}`,tasks=createTaskStore(db);
  const archived=tasks.createTask(event.id,{title:'過去の期限を保持',due_date:'2027-01-05',status:'DONE'},actor);
  const before=tasks.getTask(event.id,archived.id);
  await client.request(root,'PATCH',{dates:['2027-02-01']},409);
  let preview=(await json(root+'/schedule-preview','POST',{dates:['2027-02-01'],base_date:null})).preview;
  assert.deepEqual(preview.items,[]);
  const payload={dates:preview.new_dates,base_date:null,preview_token:preview.preview_token,decisions:[]};
  await client.request(root+'/reschedule','POST',payload,403,{Origin:'https://untrusted.invalid'});
  await client.request(root+'/reschedule','POST',{...payload,actor_id:999},400);
  await client.request(root+'/reschedule','POST',{...payload,decisions:[{task_id:archived.id,action:'custom',due_date:'2028-01-01'}]},400);
  await client.request(root,'PATCH',{venue:'changed elsewhere'});
  const result=await json(root+'/reschedule','POST',payload);
  assert.deepEqual(result.history.updated_task_ids,[]);assert.deepEqual(result.history.decisions,[]);
  assert.deepEqual((await json(root)).dates,['2027-02-01']);assert.equal((await json(root)).venue,'changed elsewhere');
  assert.deepEqual(tasks.getTask(event.id,archived.id),before);
  assert.equal((await json(root+'/reschedule','POST',payload)).replayed,true);
  const stale=(await json(root+'/schedule-preview','POST',{dates:['2027-03-01'],base_date:null})).preview;
  await keepSchedule(client,event.id,['2027-04-01']);
  await client.request(root+'/reschedule','POST',{dates:stale.new_dates,base_date:null,preview_token:stale.preview_token,decisions:[]},409);
  assert.deepEqual(tasks.getTask(event.id,archived.id),before);
  assert.equal((await json(root+'/schedule-history')).history.length,2);
  console.log('PASS: active date changes, CSRF, preview conflict, replay, history and complete archived deadline preservation');
 }finally{await client.request(`/api/seminars/${event.id}`,'DELETE');}
}
