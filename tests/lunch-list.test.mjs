import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyLunch, summarizeLunch } from '../types/lunch.ts';
import { emptyLunchListFilter, filterLunchList, lunchListDates } from '../types/lunch-list.ts';
const plan = (id, input = {}) => ({ ...emptyLunch(), id, seminar_id: 1, version: 1, updated_at: '2026-12-06T00:00:00Z', ...input });
const plans = [
  plan(7, { date: null, quantity: null }),
  plan(5, { date: '2027-06-08', shop_name: 'ＢＥＮＴＯ屋', menu: 'カレー', status: 'PLANNED', quantity: 0, unit_price: 0 }),
  plan(2, { date: '2027-06-01', targets: ['LECTURER', 'SUPPORT'], quantities: { LECTURER: 2, SUPPORT: 3 }, quantity: 5, unit_price: 1000, additional_cost: 500, shop_name: 'ＢＥＮＴＯ屋', menu: 'カレー', status: 'ORDERED' }),
  plan(1, { date: '2027-06-01', quantity: 100, unit_price: 1200, status: 'CANCELLED', shop_name: '別の店' }),
];
test('lunch filters combine all criteria, normalize fullwidth search and do not mutate records or their order', () => {
  const before = structuredClone(plans), filter = { ...emptyLunchListFilter(), target: 'SUPPORT', date: '2027-06-01', status: 'ORDERED', search: 'bento カレー' };
  assert.deepEqual(filterLunchList(plans, filter).map(p => p.id), [2]);
  assert.deepEqual(summarizeLunch(filterLunchList(plans, filter)), { quantity: '5', quantity_unknown: 0, cost: '5500', cost_unknown: 0 });
  assert.deepEqual(filterLunchList(plans, { ...filter, status: 'PLANNED' }), []);
  assert.deepEqual(filterLunchList(plans, { ...filter, search: '別の店' }), []);
  assert.deepEqual(filterLunchList(plans, { ...emptyLunchListFilter(), date: 'UNSET' }).map(p => p.id), [7]);
  assert.deepEqual(filterLunchList(plans, emptyLunchListFilter()).map(p => p.id), [1, 2, 5, 7]);
  assert.deepEqual(plans, before);
});
test('lunch dates keep old schedules and unknown/zero costs distinct, cancelled orders remain visible but excluded', () => {
  assert.deepEqual(lunchListDates(plans, ['2027-07-01', '2027-07-01']), ['2027-06-01', '2027-06-08', '2027-07-01']);
  const visible = filterLunchList(plans, emptyLunchListFilter());
  assert.equal(visible.length, 4);
  assert.deepEqual(summarizeLunch(visible), { quantity: '5', quantity_unknown: 1, cost: '5500', cost_unknown: 1 });
  assert.deepEqual(summarizeLunch(filterLunchList(plans, { ...emptyLunchListFilter(), status: 'CANCELLED' })), { quantity: '0', quantity_unknown: 0, cost: '0', cost_unknown: 0 });
  assert.deepEqual(summarizeLunch([plans[1]]), { quantity: '0', quantity_unknown: 0, cost: '0', cost_unknown: 0 });
});
