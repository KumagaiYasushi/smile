import assert from 'node:assert/strict';

export async function smokeCapacity(client) {
  const json = async (...args) => (await client.request(...args)).json();
  const ids = [];
  try {
    for (const event_type of ['BASIC_COURSE', 'LECTURE', 'SEMINAR', 'OTHER']) {
      const event = await json('/api/seminars', 'POST', { name: '架空の定員確認', event_type, occurrence_type: 'MULTIPLE', dates: ['2027-01-01', '2027-02-01'], capacity: 2, lecturer_role: 'SOCIETY_LECTURER', lecturer_name: '【架空】名簿未連携の講師', assistant_members: ['【架空】旧サポート'], generate_tasks: false }, 201);
      ids.push(event.id);
      const path = `/api/seminars/${event.id}`;
      assert.equal(event.capacity, 2);
      assert.equal((await json(path)).capacity, 2);
      const p = await json(`${path}/participants`, 'POST', { name: '架空の入金済申込', payment_method: 'bank_transfer', payment_status: 'paid', paid_amount: 8800, amount_due: 10000 }, 201);
      const receipt = (await json(`${path}/participants/${p.id}/receipt`, 'POST')).receipt;
      await json(`${path}/participants`, 'POST', { name: '架空の未入金申込' }, 201);
      assert.equal((await json(`${path}/participants`)).length, 2); // Includes unpaid; not multiplied by two dates.
      const beforePeople = await json(`${path}/participants`);
      const beforeHistory = await json(`${path}/participants/${p.id}/payment-history`);
      await client.request(path, 'PATCH', { capacity: 3, speakers: [{ role: 'SOCIETY_LECTURER', id: null, name: event.lecturer_name, facility: '', theme: '', date: event.dates[0] }] }, 400);
      for (const body of [{}, { capacity: 3, name: '変えさせない' }, { capacity: '3' }, { capacity: -1 }, []]) await client.request(`${path}/capacity`, 'PATCH', body, 400);
      await client.request(`${path}/capacity`, 'PATCH', { capacity: 3 }, 403, { Origin: 'https://foreign.invalid' });
      const beforeCapacitySave = await json(path);
      const saved = await client.request(`${path}/capacity`, 'PATCH', { capacity: 3 });
      assert.equal(saved.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await saved.json(), { capacity: 3 });
      const afterCapacitySave = await json(path);
      assert.equal(afterCapacitySave.capacity, 3);
      for (const key of Object.keys(beforeCapacitySave).filter(key => !['capacity', 'updated_at'].includes(key))) assert.deepEqual(afterCapacitySave[key], beforeCapacitySave[key]);
      await client.request(`${path}/capacity`, 'PATCH', { capacity: 2 });
      await client.request(`/api/seminars/${event.id+99999}/capacity`, 'PATCH', { capacity: 2 }, 404);
      for (const capacity of [0, null, 2]) assert.deepEqual(await json(`${path}/capacity`, 'PATCH', { capacity }), { capacity });
      for (const capacity of [-1, 0.5, '10', true, {}, [], Number.MAX_SAFE_INTEGER + 1]) {
        await client.request(path, 'PATCH', { capacity, name: '不正な変更' }, 400);
        assert.equal((await json(path)).name, event.name);
        assert.equal((await json(path)).capacity, 2);
        await client.request('/api/seminars', 'POST', { name: '不正な定員', occurrence_type: 'SINGLE', capacity }, 400);
      }
      await client.request(path, 'PATCH', { capacity: 20 }, 403, { Origin: 'https://foreign.invalid' });
      assert.equal((await json(path)).capacity, 2);
      assert.equal((await json(path, 'PATCH', { notes: '従来の更新' })).capacity, 2);
      for (const capacity of [1, 0, null, Number.MAX_SAFE_INTEGER, 2]) assert.equal((await json(path, 'PATCH', { capacity })).capacity, capacity);
      assert.deepEqual(await json(`${path}/participants`), beforePeople);
      assert.deepEqual(await json(`${path}/participants/${p.id}/payment-history`), beforeHistory);
      assert.deepEqual(await json(`${path}/participants/${p.id}/receipt`), receipt);
      await client.request(`${path}/participants`, 'POST', { name: '架空の超過確認用' }, 409);
      assert.equal((await json(`${path}/participants`)).length, 2);
      assert.deepEqual(await json(`${path}/participants/${p.id}/receipt`), receipt);
    }
    console.log('PASS: event capacity for four types, omitted/null/zero values, integer validation, unpaid and repeated-date counting, full-event registration rejection, CSRF, and retained payment history/receipts');
  } finally { for (const id of ids) await client.request(`/api/seminars/${id}`, 'DELETE'); }
}
