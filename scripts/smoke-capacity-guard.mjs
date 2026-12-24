import assert from 'node:assert/strict';

export async function smokeCapacityGuard(client, db, base) {
  const json = async (...args) => (await client.request(...args)).json();
  const ids=[];
  const tables=['participants','participant_reception','participant_reception_history','participant_payment_history','participant_receipts','participant_mail_outbox','sqlite_sequence'];
  const snapshot=()=>tables.map(table=>db.prepare(`SELECT * FROM ${table}`).all());
  try {
    for(const event_type of ['BASIC_COURSE','LECTURE','SEMINAR','OTHER']) {
      const event=await json('/api/seminars','POST',{name:'架空の定員保存チェック',event_type,occurrence_type:'SINGLE',dates:['2027-01-01'],capacity:2},201);
      ids.push(event.id);
      const path=`/api/seminars/${event.id}`, people=`${path}/participants`;
      const paid=await json(people,'POST',{name:'架空の入金済申込',payment_status:'paid',payment_method:'bank_transfer',paid_amount:8800,amount_due:10000},201);
      const receipt=(await json(`${people}/${paid.id}/receipt`,'POST')).receipt;
      const paymentHistory=await json(`${people}/${paid.id}/payment-history`);
      const pending=await Promise.all(['A','B'].map(name=>fetch(`${base}${people}`,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',Cookie:client.cookie()},body:JSON.stringify({name:`架空の同時申込${name}`})})));
      assert.deepEqual(pending.map(r=>r.status).sort(),[201,409]);
      const winner=await pending.find(r=>r.status===201).json();
      const full=snapshot();
      await client.request(people,'POST',{name:'架空の満席時の追加'},409);
      assert.deepEqual(snapshot(),full);
      await json(`${people}/${paid.id}/reception`,'PATCH',{status:'confirmed',expected_revision:1});
      await json(`${people}/${paid.id}/reception`,'PATCH',{status:'cancelled',expected_revision:2});
      const next=await json(people,'POST',{name:'架空のキャンセル後の申込'},201);
      const beforeReturn=snapshot();
      await client.request(`${people}/${paid.id}/reception`,'PATCH',{status:'pending',expected_revision:3},409);
      assert.deepEqual(snapshot(),beforeReturn);
      await json(`${people}/${winner.id}/reception`,'PATCH',{status:'cancelled',expected_revision:1});
      await json(`${people}/${paid.id}/reception`,'PATCH',{status:'confirmed',expected_revision:3});
      await json(`${people}/${paid.id}/reception`,'PATCH',{status:'pending',expected_revision:4});
      await json(`${path}/capacity`,'PATCH',{capacity:1});
      await json(`${people}/${paid.id}/reception`,'PATCH',{status:'confirmed',expected_revision:5});
      await client.request(people,'POST',{name:'架空の超過時の申込'},409);
      await json(`${people}/${paid.id}/reception`,'PATCH',{status:'cancelled',expected_revision:6});
      await client.request(`${people}/${paid.id}/reception`,'PATCH',{status:'confirmed',expected_revision:7},409);
      await json(`${path}/capacity`,'PATCH',{capacity:2});
      await json(`${people}/${paid.id}/reception`,'PATCH',{status:'confirmed',expected_revision:7});
      db.prepare('DELETE FROM participant_reception_history WHERE participant_id=?').run(next.id);
      db.prepare('DELETE FROM participant_reception WHERE participant_id=?').run(next.id);
      const unknown=snapshot();
      await client.request(people,'POST',{name:'架空の未設定がある状態での追加'},409);
      await client.request(`${people}/${winner.id}/reception`,'PATCH',{status:'pending',expected_revision:2},409);
      assert.deepEqual(snapshot(),unknown);
      await json(`${people}/${next.id}/reception`,'PATCH',{status:'confirmed',expected_revision:0});
      await json(`${path}/capacity`,'PATCH',{capacity:0});
      await client.request(people,'POST',{name:'架空の定員0の追加'},409);
      await json(`${people}/${paid.id}/reception`,'PATCH',{status:'pending',expected_revision:8});
      assert.deepEqual(await json(`${people}/${paid.id}/receipt`),receipt);
      assert.deepEqual(await json(`${people}/${paid.id}/payment-history`),paymentHistory);
      await json(`${path}/capacity`,'PATCH',{capacity:null});
      await json(people,'POST',{name:'架空の定員未設定時の手動登録'},201);
    }
    console.log('PASS: capacity guard for four event types, concurrent last-slot creation, pending holds, cancellation/return, zero/unset/reduced capacity, legacy resolution, rollback and retained receipt/payment history');
  } finally {for(const id of ids)await client.request(`/api/seminars/${id}`,'DELETE');}
}
