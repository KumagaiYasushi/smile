import assert from 'node:assert/strict';
import test from 'node:test';
import {sortParticipants,parseParticipantSortPreference,participantPaymentLabel} from '../lib/participant-sort.ts';

const person=(id,reception_status,payment_status,payment_confirmed_at,attended)=>Object.freeze({id,name:`架空${id}`,reception_status,payment_status,payment_confirmed_at,attended,paid_amount:id===1?8800:null});
const people=Object.freeze([
  person(1,'confirmed','paid','2026-12-03T00:00:00Z',true),
  person(2,'pending','unpaid',null,false),
  person(3,'waitlisted','unpaid',null,true),
  person(4,'cancelled','paid',null,false),
  person(5,null,'unpaid',null,false),
  person(6,'confirmed','unpaid',null,false),
  person(7,'pending','unpaid',null,false),
]);
const ids=(field,direction='asc')=>sortParticipants(people,{field,direction}).map(p=>p.id);

test('registration order and its reverse use a new array without mutating the source records',()=>{
  const before=JSON.stringify(people);
  assert.deepEqual(ids('registered'),[1,2,3,4,5,6,7]);
  assert.deepEqual(ids('registered','desc'),[7,6,5,4,3,2,1]);
  assert.notEqual(sortParticipants(people,{field:'registered',direction:'asc'}),people);
  for(const field of ['registered','reception','payment','attendance','combined'])for(const direction of ['asc','desc'])sortParticipants(people,{field,direction});
  assert.equal(JSON.stringify(people),before);
  assert.deepEqual(sortParticipants([],{field:'combined',direction:'desc'}),[]);
});
test('reception sorting includes waiting and unknown states and keeps registration order within ties',()=>{
  assert.deepEqual(ids('reception'),[2,7,1,6,3,4,5]);
  assert.deepEqual(ids('reception','desc'),[5,4,3,1,6,2,7]);
});
test('payment sorting matches unpaid, historical confirmation-pending and confirmed-paid labels',()=>{
  assert.deepEqual(ids('payment'),[2,3,5,6,7,4,1]);
  assert.deepEqual(ids('payment','desc'),[1,4,2,3,5,6,7]);
  assert.equal(participantPaymentLabel(people[0]),'入金済');
  assert.equal(participantPaymentLabel(people[3]),'入金確認待ち');
  assert.equal(participantPaymentLabel(people[1]),'未入金');
  assert.equal(participantPaymentLabel({...people[0],payment_confirmed_at:''}),'入金確認待ち');
  assert.equal(participantPaymentLabel({...people[0],payment_status:'unpaid'}),'未入金');
});
test('attendance sorting preserves unconfirmed as unconfirmed rather than inventing absence',()=>{
  assert.deepEqual(ids('attendance'),[2,4,5,6,7,1,3]);
  assert.deepEqual(ids('attendance','desc'),[1,3,2,4,5,6,7]);
});
test('combined sorting uses reception then payment then attendance, with stable equal groups in both directions',()=>{
  assert.deepEqual(ids('combined'),[2,7,6,1,3,4,5]);
  assert.deepEqual(ids('combined','desc'),[5,4,3,1,6,2,7]);
});
test('invalid browser preferences safely fall back to the original registration order',()=>{
  for(const field of ['registered','reception','payment','attendance','combined'])assert.deepEqual(parseParticipantSortPreference({field,direction:'desc'}),{field,direction:'desc'});
  for(const value of [null,[],{},'payment',{field:'__proto__',direction:'asc'},{field:'payment',direction:'unknown'}])assert.deepEqual(parseParticipantSortPreference(value),{field:'registered',direction:'asc'});
});
