import assert from 'node:assert/strict';
import test from 'node:test';
import {DEFAULT_PARTICIPANT_FILTERS,filterParticipants} from '../lib/participant-filter.ts';
import {sortParticipants} from '../lib/participant-sort.ts';

const person=(id,reception_status,payment_status,payment_confirmed_at,attended)=>Object.freeze({
  id,name:`架空${id}`,reception_status,payment_status,payment_confirmed_at,attended,
  amount_due:10000,paid_amount:payment_confirmed_at?8800:null,issued_receipt_id:payment_confirmed_at?100:null,
});
const people=Object.freeze([
  person('A','pending','unpaid',null,false),
  person('B','confirmed','paid','2026-12-03T00:00:00Z',true),
  person('C','cancelled','paid','2026-12-03T00:00:00Z',false),
  person('D','waitlisted','unpaid',null,false),
  person('E',null,'paid',null,true),
  person('F','confirmed','unpaid',null,false),
]);
const selected=filters=>filterParticipants(people,{...DEFAULT_PARTICIPANT_FILTERS,...filters});
const ids=filters=>selected(filters).map(p=>p.id);

test('all filters initially show the whole roster, including legacy and cancelled records',()=>{
  assert.deepEqual(DEFAULT_PARTICIPANT_FILTERS,{reception:'all',payment:'all',attendance:'all'});
  assert.deepEqual(ids({}),['A','B','C','D','E','F']);
  assert.deepEqual(filterParticipants([],DEFAULT_PARTICIPANT_FILTERS),[]);
});
test('each reception filter includes exactly that status, with null kept as unset',()=>{
  for(const [reception,expected] of [['pending',['A']],['confirmed',['B','F']],['cancelled',['C']],['waitlisted',['D']],['unset',['E']]])assert.deepEqual(ids({reception}),expected);
});
test('payment filters distinguish historical confirmation-pending flags from confirmed money',()=>{
  assert.deepEqual(ids({payment:'unpaid'}),['A','D','F']);
  assert.deepEqual(ids({payment:'pending'}),['E']);
  assert.deepEqual(ids({payment:'paid'}),['B','C']);
  const historical=people.map(p=>p.id==='E'?{...p,payment_confirmed_at:''}:p);
  assert.deepEqual(filterParticipants(historical,{...DEFAULT_PARTICIPANT_FILTERS,payment:'pending'}).map(p=>p.id),['E']);
});
test('attendance unconfirmed and present remain separate, without inferring absence',()=>{
  assert.deepEqual(ids({attendance:'unconfirmed'}),['A','C','D','F']);
  assert.deepEqual(ids({attendance:'attended'}),['B','E']);
});
test('two and three selected conditions are ANDed and a zero-result combination stays empty',()=>{
  assert.deepEqual(ids({reception:'confirmed',payment:'unpaid'}),['F']);
  assert.deepEqual(ids({reception:'confirmed',payment:'unpaid',attendance:'unconfirmed'}),['F']);
  assert.deepEqual(ids({reception:'confirmed',payment:'unpaid',attendance:'attended'}),[]);
  assert.deepEqual(ids({payment:'paid',attendance:'unconfirmed'}),['C']);
});
test('filtering then sorting keeps the existing directions and registration order within ties',()=>{
  const filtered=selected({payment:'unpaid'});
  assert.deepEqual(sortParticipants(filtered,{field:'reception',direction:'asc'}).map(p=>p.id),['A','F','D']);
  assert.deepEqual(sortParticipants(filtered,{field:'reception',direction:'desc'}).map(p=>p.id),['D','F','A']);
  assert.deepEqual(sortParticipants(filtered,{field:'registered',direction:'desc'}).map(p=>p.id),['F','D','A']);
  assert.deepEqual(sortParticipants(filtered,{field:'attendance',direction:'desc'}).map(p=>p.id),['A','D','F']);
});
test('filtering and sorting do not mutate participants, amounts, receipts, or the original registration order',()=>{
  const before=JSON.stringify(people);
  const result=selected({reception:'confirmed'});
  assert.notEqual(result,people);assert.equal(result[0],people[1]);
  sortParticipants(result,{field:'combined',direction:'desc'});
  assert.equal(JSON.stringify(people),before);
  assert.deepEqual(ids({}),['A','B','C','D','E','F']);
});
