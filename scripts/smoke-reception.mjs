import assert from 'node:assert/strict';

export async function smokeReception(client, db) {
  const json = async (...args) => (await client.request(...args)).json();
  const ids = [];
  try {
    for (const event_type of ['BASIC_COURSE','LECTURE','SEMINAR','OTHER']) {
      const event = await json('/api/seminars','POST',{name:'架空の受付状態確認',event_type,occurrence_type:'SINGLE',dates:['2027-01-01'],capacity:4},201);
      ids.push(event.id);
      const path = `/api/seminars/${event.id}`;
      const paid = await json(`${path}/participants`,'POST',{name:'架空の入金済申込',payment_status:'paid',payment_method:'bank_transfer',paid_amount:8800,amount_due:10000},201);
      const unpaid = await json(`${path}/participants`,'POST',{name:'架空の未入金申込'},201);
      assert.equal(paid.reception_status,'pending'); assert.equal(unpaid.reception_status,'pending');
      const receipt = (await json(`${path}/participants/${paid.id}/receipt`,'POST')).receipt;
      const paymentHistory = await json(`${path}/participants/${paid.id}/payment-history`);
      const people = db.prepare('SELECT * FROM participants WHERE seminar_id=? ORDER BY id').all(event.id);
      const mail = db.prepare('SELECT * FROM participant_mail_outbox WHERE seminar_id=? ORDER BY id').all(event.id);
      const receptionPath = `${path}/participants/${paid.id}/reception`;
      const response = await client.request(receptionPath);
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.deepEqual(await response.json(),{reception_status:'pending',reception_revision:1});
      for(const input of [{},{status:null,expected_revision:1},{status:'paid',expected_revision:1},{status:'confirmed',expected_revision:'1'},{status:'confirmed',expected_revision:1,paid_amount:0}]) await client.request(receptionPath,'PATCH',input,400);
      await client.request(receptionPath,'PATCH',{status:'confirmed',expected_revision:1},403,{Origin:'https://foreign.invalid'});
      let revision=1;
      for(const status of ['confirmed','cancelled','pending']) {
        const saved=await client.request(receptionPath,'PATCH',{status,expected_revision:revision});
        assert.equal(saved.headers.get('cache-control'),'no-store');
        assert.deepEqual(await saved.json(),{reception_status:status,reception_revision:++revision});
        assert.equal((await json(`${path}/participants/${paid.id}`)).reception_status,status);
        assert.equal((await json(`${path}/participants`)).find(p=>p.id===paid.id).reception_status,status);
      }
      await client.request(receptionPath,'PATCH',{status:'confirmed',expected_revision:1},409);
      assert.deepEqual(await json(receptionPath,'PATCH',{status:'pending',expected_revision:revision}),{reception_status:'pending',reception_revision:revision});
      await json(`${path}/participants/${unpaid.id}/reception`,'PATCH',{status:'confirmed',expected_revision:1});
      assert.equal((await json(`${path}/participants/${unpaid.id}`)).payment_status,'unpaid');
      await client.request(`${path}/participants/${paid.id}`,'PATCH',{reception_status:'confirmed'},400);
      for (const suffix of [`/api/seminars/${event.id+999999}/participants/${paid.id}/reception`,`${path}/participants/999999/reception`]) {
        await client.request(suffix,'GET',undefined,404);
        await client.request(suffix,'PATCH',{status:'confirmed',expected_revision:1},404);
      }
      assert.deepEqual(db.prepare('SELECT * FROM participants WHERE seminar_id=? ORDER BY id').all(event.id),people);
      assert.deepEqual(db.prepare('SELECT * FROM participant_mail_outbox WHERE seminar_id=? ORDER BY id').all(event.id),mail);
      assert.deepEqual(await json(`${path}/participants/${paid.id}/payment-history`),paymentHistory);
      assert.deepEqual(await json(`${path}/participants/${paid.id}/receipt`),receipt);
      assert.equal((await json(path)).capacity,4);
      const historyPath=`${path}/participants/${paid.id}/reception-history`;
      const stored=db.prepare('SELECT * FROM participant_reception_history WHERE participant_id=? ORDER BY revision').all(paid.id);
      const historyResponse=await client.request(historyPath);
      assert.equal(historyResponse.headers.get('cache-control'),'no-store');assert.ok(historyResponse.headers.get('vary').split(',').some(value=>value.trim().toLowerCase()==='cookie'));
      const receptionHistory=await historyResponse.json();
      assert.deepEqual(receptionHistory.participant,{id:paid.id,name:paid.name});
      assert.deepEqual(receptionHistory.items.map(x=>[x.revision,x.before,x.after]),[[4,'cancelled','pending'],[3,'confirmed','cancelled'],[2,'pending','confirmed'],[1,null,'pending']]);
      assert.ok(receptionHistory.items.every(x=>x.actor.email==='member@example.invalid'));
      assert.deepEqual((await json(historyPath+'?before=2')).items.map(x=>x.revision),[1]);
      for(const query of ['','0','-1','1.5','bad','9007199254740992','2&before=3'])await client.request(historyPath+'?before='+query,'GET',undefined,400);
      for(const method of ['POST','PATCH','DELETE'])await client.request(historyPath,method,{status:'confirmed'},405);
      await client.request(`/api/seminars/${event.id+999999}/participants/${paid.id}/reception-history`,'GET',undefined,404);
      await client.request(`${path}/participants/999999/reception-history`,'GET',undefined,404);
      assert.deepEqual(db.prepare('SELECT * FROM participant_reception_history WHERE participant_id=? ORDER BY revision').all(paid.id),stored);
      assert.deepEqual(db.prepare('SELECT * FROM participants WHERE seminar_id=? ORDER BY id').all(event.id),people);
      assert.deepEqual(await json(`${path}/participants/${paid.id}/receipt`),receipt);
      // Simulate one legacy registration, without changing its money or identity.
      db.prepare('DELETE FROM participant_reception_history WHERE participant_id=?').run(paid.id);
      db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(paid.id);
      assert.deepEqual(await json(receptionPath),{reception_status:null,reception_revision:0});
      assert.deepEqual((await json(historyPath)).items,[]);
      assert.deepEqual(await json(receptionPath,'PATCH',{status:'confirmed',expected_revision:0}),{reception_status:'confirmed',reception_revision:1});
      assert.deepEqual((await json(historyPath)).items.map(x=>[x.revision,x.before,x.after]),[[1,null,'confirmed']]);
      assert.deepEqual(db.prepare('SELECT * FROM participants WHERE seminar_id=? ORDER BY id').all(event.id),people);
    }
    console.log('PASS: reception for all four types, legacy unknown/new pending, independent payment, dedicated strict API, revision conflicts, scope/CSRF, no mail queue changes, and retained money/history/receipts');
  } finally { for(const id of ids) await client.request(`/api/seminars/${id}`,'DELETE'); }
}
