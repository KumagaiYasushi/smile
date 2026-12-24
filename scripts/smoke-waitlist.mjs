import assert from 'node:assert/strict';

export async function smokeWaitlist(client,db) {
  const json=async(...args)=>(await client.request(...args)).json();
  const ids=[];
  const snapshot=()=>['participants','participant_reception','participant_reception_history','participant_waitlist_entries','event_waitlist_settings','event_waitlist_settings_history','participant_payment_history','participant_receipts','participant_mail_outbox','sqlite_sequence'].map(table=>db.prepare(`SELECT * FROM ${table}`).all());
  try {
    for(const event_type of ['BASIC_COURSE','LECTURE','SEMINAR','OTHER']) {
      const event=await json('/api/seminars','POST',{name:'架空の待機管理',event_type,occurrence_type:'SINGLE',dates:['2027-01-01'],capacity:1},201);ids.push(event.id);
      const path=`/api/seminars/${event.id}`,people=`${path}/participants`,setting=`${path}/waitlist`;
      const paid=await json(people,'POST',{name:'架空の入金済申込',payment_status:'paid',payment_method:'bank_transfer',paid_amount:8800,amount_due:10000},201);
      const receipt=(await json(`${people}/${paid.id}/receipt`,'POST')).receipt;
      const paymentHistory=await json(`${people}/${paid.id}/payment-history`);
      const raw=db.prepare('SELECT * FROM participants WHERE id=?').get(paid.id);
      assert.deepEqual(await json(setting),{enabled:false,revision:0,entries:[]});
      await client.request(people,'POST',{name:'架空の無効時の待機',initial_reception:'waitlisted'},409);
      await client.request(setting,'PATCH',{enabled:true,expected_revision:0},403,{Origin:'https://foreign.invalid'});
      for(const body of [{},[],{enabled:1,expected_revision:0},{enabled:true,expected_revision:'0'},{enabled:true,expected_revision:0,extra:true}])await client.request(setting,'PATCH',body,400);
      assert.equal((await json(setting,'PATCH',{enabled:true,expected_revision:0})).enabled,true);
      await client.request(setting,'PATCH',{enabled:false,expected_revision:0},409);
      await client.request(`/api/seminars/${event.id+999999}/waitlist`,'GET',undefined,404);
      await client.request(people,'POST',{name:'架空の不正な受付',initial_reception:'confirmed'},400);
      const mail=db.prepare('SELECT * FROM participant_mail_outbox').all();
      const a=await json(people,'POST',{name:'架空先頭',initial_reception:'waitlisted'},201);
      const b=await json(people,'POST',{name:'架空次候補',initial_reception:'waitlisted'},201);
      assert.equal(a.reception_status,'waitlisted');assert.equal(b.reception_status,'waitlisted');
      assert.equal((await json(`${people}/${a.id}`,'PATCH',{notes:'架空の待機中のメモ'})).reception_status,'waitlisted');
      const response=await client.request(setting);assert.equal(response.headers.get('cache-control'),'no-store');
      assert.deepEqual((await response.json()).entries.map(p=>p.participant_id),[a.id,b.id]);
      const full=snapshot();
      await client.request(`${people}/${a.id}/reception`,'PATCH',{status:'confirmed',expected_revision:1},409);
      await client.request(`${people}/${b.id}/reception`,'PATCH',{status:'confirmed',expected_revision:1},409);
      await client.request(setting,'PATCH',{enabled:false,expected_revision:1},409);
      assert.deepEqual(snapshot(),full);
      await json(`${path}/capacity`,'PATCH',{capacity:2});
      await client.request(people,'POST',{name:'架空の待機者を追い越す申込'},409);
      await json(`${people}/${a.id}/reception`,'PATCH',{status:'confirmed',expected_revision:1});
      const promotedHistory=await json(`${people}/${a.id}/reception-history`);
      assert.deepEqual(promotedHistory.items.map(entry=>[entry.before,entry.after]),[['waitlisted','confirmed'],[null,'waitlisted']]);
      assert.equal((await json(`${people}/${b.id}`)).reception_status,'waitlisted');
      await json(`${people}/${paid.id}/reception`,'PATCH',{status:'cancelled',expected_revision:1});
      assert.equal((await json(`${people}/${b.id}`)).reception_status,'waitlisted','no automatic promotion after a cancellation');
      await json(`${people}/${b.id}/reception`,'PATCH',{status:'cancelled',expected_revision:1});
      const c=await json(people,'POST',{name:'架空の新しい候補',initial_reception:'waitlisted'},201);
      await json(`${people}/${b.id}/reception`,'PATCH',{status:'waitlisted',expected_revision:2});
      assert.deepEqual((await json(setting)).entries.map(p=>p.participant_id),[c.id,b.id]);
      await json(`${path}/capacity`,'PATCH',{capacity:null});
      await client.request(`${people}/${c.id}/reception`,'PATCH',{status:'confirmed',expected_revision:1},409);
      await json(`${path}/capacity`,'PATCH',{capacity:3});
      db.prepare('DELETE FROM participant_reception_history WHERE participant_id=?').run(a.id);db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(a.id);
      await client.request(`${people}/${c.id}/reception`,'PATCH',{status:'confirmed',expected_revision:1},409);
      await json(`${people}/${a.id}/reception`,'PATCH',{status:'confirmed',expected_revision:0});
      await json(`${people}/${c.id}/reception`,'PATCH',{status:'confirmed',expected_revision:1});
      await client.request(`${people}/${b.id}/reception`,'PATCH',{status:'pending',expected_revision:3},409);
      await json(`${people}/${b.id}/reception`,'PATCH',{status:'cancelled',expected_revision:3});
      assert.equal((await json(setting,'PATCH',{enabled:false,expected_revision:1})).enabled,false);
      assert.deepEqual(db.prepare('SELECT * FROM participants WHERE id=?').get(paid.id),raw);
      assert.deepEqual(await json(`${people}/${paid.id}/receipt`),receipt);
      assert.deepEqual(await json(`${people}/${paid.id}/payment-history`),paymentHistory);
      assert.deepEqual(db.prepare('SELECT * FROM participant_mail_outbox').all(),mail);
    }
    console.log('PASS: event-scoped waitlist enablement, explicit full-event registration, FIFO/rejoin, manual head-only promotion, no auto promotion, priority/capacity/unknown/revision/auth/CSRF guards, and retained receipts/history with no mail queue writes');
  }finally{for(const id of ids)await client.request(`/api/seminars/${id}`,'DELETE');}
}
