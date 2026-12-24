import assert from 'node:assert/strict';
import {createTaskStore} from '../lib/tasks.ts';
import {createTemplateStore} from '../lib/task-templates.ts';
import {createStandardTaskStore} from '../lib/standard-tasks.ts';
import {createTaskMailStore} from '../lib/task-mail.ts';
import {createMailHistoryStore} from '../lib/mail-history.ts';
export async function smokeTaskRetirement(client,db){
 const json=async(...args)=>(await client.request(...args)).json();
 createTemplateStore(db);const tasks=createTaskStore(db);
 const event=await json('/api/seminars','POST',{name:'架空のタスク停止確認',occurrence_type:'MULTIPLE',dates:['2027-01-01'],generate_tasks:true},201);
 try{
  assert.equal(tasks.listTasks(event.id).length,0);
  const actor=(await json('/api/auth/me')).user.id;
  const task=tasks.createTask(event.id,{title:'保管する過去タスク',due_date:'2027-01-01',status:'IN_PROGRESS',assignee_id:actor},actor);
  const archivedMail=createTaskMailStore(db,{legacyEnabled:true});archivedMail.save(event,task.id,{version:0,to:'past@example.invalid',subject:'保存済み依頼',body:'保持する本文'},actor);
  createStandardTaskStore(db);
  const messageId='<archived-task@example.invalid>',pastHistory=createMailHistoryStore(db);
  pastHistory.capture({source:'TASK',source_id:task.id,event_id:event.id,event_name:event.name,kind:'TASK',recipient:'past@example.invalid',sender:'sender@example.invalid',subject:'保存済み依頼',body:'保持する本文',message_id:messageId,owner_id:actor,started_at:'2020-01-01T00:00:00Z'});
  pastHistory.failed('TASK',task.id,messageId,false);
  assert.equal(pastHistory.list().pending_count,0);

  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE '%task%' OR name='outbound_mail_history') ORDER BY name").all().map(p=>p.name);
  const snapshot=()=>Object.fromEntries(tables.map(name=>[name,db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all()]));const before=snapshot();
  const root=`/api/seminars/${event.id}/tasks`;
  for(const [path,methods] of [[root,['GET','POST']],[root+'/initialize',['POST']],[root+`/${task.id}`,['GET','PATCH','DELETE']],[root+`/${task.id}/mail`,['GET','PATCH']],[root+`/${task.id}/mail/send`,['POST']],[root+`/${task.id}/role-link`,['GET','PUT']],[root+'/template-preview',['POST']],[root+'/apply-templates',['POST']],['/api/task-templates',['GET','POST']],['/api/task-templates/1',['PATCH']],['/api/dashboard',['GET']]])for(const method of methods){const result=await json(path,method,method==='GET'?undefined:{legacyEnabled:true,version:task.version},410);assert.equal(result.code,'TASK_MANAGEMENT_RETIRED');}
  await client.request(root,'POST',{},403,{Origin:'https://untrusted.invalid'});
  await client.request(`/api/member-page/1`,'POST',{action:'task',event_id:event.id,task_id:task.id,data:{status:'DONE',version:task.version}},410);
  await client.request(`/api/seminars/${event.id}`,'PATCH',{notes:'通常の変更を保持'});
  assert.deepEqual(snapshot(),before,'retired endpoints and event saves keep all task records and drafts unchanged');
  assert.equal((await json('/api/gmail/sync','POST',{})).updated,0);
  assert.deepEqual(snapshot(),before);
  for(const [path,ending]of [[`/seminars/${event.id}/tasks`,`/seminars/${event.id}`],[`/seminars/${event.id}/email-templates`,`/seminars/${event.id}`],['/task-templates','/settings']])assert.ok((await client.request(path,'GET',undefined,307)).headers.get('location').endsWith(ending));
  assert.deepEqual(snapshot(),before);
  assert.equal((await json(`/api/seminars/${event.id}`)).notes,'通常の変更を保持');
  console.log('PASS: task API retirement, direct URL redirects, no automatic tasks, archived tasks/drafts/audits retained, event saves and general mail sync preserved');
 }finally{await client.request(`/api/seminars/${event.id}`,'DELETE');}
}
