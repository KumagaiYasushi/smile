import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { parseHistoryCursor, readParticipantPaymentHistory } from '../lib/participant-payment-history.ts';
import { historyAmount, historyDate } from '../types/participant-payment-history.ts';

function fixture() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE seminars(id INTEGER PRIMARY KEY);
    CREATE TABLE participants(id INTEGER PRIMARY KEY,seminar_id INTEGER,amount_due INTEGER,paid_amount INTEGER);
    CREATE TABLE auth_users(id INTEGER PRIMARY KEY,email TEXT,active INTEGER);
    CREATE TABLE participant_payment_history(id INTEGER PRIMARY KEY AUTOINCREMENT,seminar_id INTEGER,participant_id INTEGER,actor_id INTEGER,before_json TEXT,after_json TEXT,occurred_at TEXT);
    INSERT INTO seminars VALUES(1),(2);
    INSERT INTO participants VALUES(1,1,99000,7),(2,2,55000,8);
    INSERT INTO auth_users VALUES(1,'operator@example.invalid',0);`);
  const insert = (before, after, actor = 1, event = 1, person = 1) => db.prepare('INSERT INTO participant_payment_history(seminar_id,participant_id,actor_id,before_json,after_json,occurred_at) VALUES(?,?,?,?,?,?)')
    .run(event, person, actor, before === null ? null : JSON.stringify(before), JSON.stringify(after), '2026-12-02T15:30:00.000Z');
  return { db, insert };
}
const payment = { payment_status: 'paid', payment_method: 'bank_transfer', amount_due: 10000, paid_amount: 8800 };

test('history reads only persisted snapshots, keeps unavailable actors and never writes', () => {
  const { db, insert } = fixture();
  try {
    insert(null, payment, null);
    insert(payment, { ...payment, amount_due: 8000 });
    insert(payment, { ...payment, amount_due: 0 }, 999);
    const before = db.prepare('SELECT * FROM participant_payment_history ORDER BY id').all();
    db.pragma('query_only = ON');
    const result = readParticipantPaymentHistory(db, 1, 1);
    assert.equal(result.items[0].after.amount_due, 0);
    assert.deepEqual(result.items[0].actor, { id: 999, email: null });
    assert.deepEqual(result.items[1].actor, { id: 1, email: 'operator@example.invalid' });
    assert.deepEqual(result.items[1].before, payment);
    assert.equal(result.items[1].after.amount_due, 8000);
    assert.equal(result.items[1].after.paid_amount, 8800);
    assert.equal(result.items[2].kind, 'created');
    assert.equal(result.items[2].before, null);
    assert.equal(result.items[2].actor, null);
    assert.deepEqual(db.prepare('SELECT * FROM participant_payment_history ORDER BY id').all(), before);
  } finally { db.close(); }
});

test('history is scoped to both the event and application, including mismatched history rows', () => {
  const { db, insert } = fixture();
  try {
    assert.deepEqual(readParticipantPaymentHistory(db, 1, 1), { items: [], next_before_id: null });
    insert(null, payment);
    insert(null, { ...payment, amount_due: 22222 }, 1, 2, 2);
    insert(null, { ...payment, amount_due: 33333 }, 1, 2, 1);
    assert.equal(readParticipantPaymentHistory(db, 1, 1).items.length, 1);
    assert.throws(() => readParticipantPaymentHistory(db, 2, 1), { status: 404 });
    assert.throws(() => readParticipantPaymentHistory(db, 1, 999), { status: 404 });
    db.prepare('DELETE FROM seminars WHERE id=1').run();
    assert.throws(() => readParticipantPaymentHistory(db, 1, 1), { status: 404 });
  } finally { db.close(); }
});

test('stable 50-row cursor pages preserve order even when newer records arrive', () => {
  const { db, insert } = fixture();
  try {
    for (let i = 0; i < 123; i++) insert(payment, { ...payment, amount_due: i });
    const first = readParticipantPaymentHistory(db, 1, 1);
    assert.equal(first.items.length, 50);
    assert.equal(first.items[0].id, 123);
    assert.equal(first.next_before_id, 74);
    insert(payment, { ...payment, amount_due: 999 });
    const second = readParticipantPaymentHistory(db, 1, 1, first.next_before_id);
    const third = readParticipantPaymentHistory(db, 1, 1, second.next_before_id);
    const ids = [...first.items, ...second.items, ...third.items].map(item => item.id);
    assert.deepEqual(ids, Array.from({ length: 123 }, (_, i) => 123 - i));
    assert.equal(third.next_before_id, null);
    assert.equal(readParticipantPaymentHistory(db, 1, 1).items[0].id, 124);
  } finally { db.close(); }
});

test('legacy snapshots distinguish missing, unset and zero, and exclude unrelated private fields', () => {
  const { db, insert } = fixture();
  try {
    insert({ paid_amount: null }, { paid_amount: 0, email: 'private@example.invalid', notes: 'PRIVATE_SENTINEL', phone: 'PRIVATE_PHONE' });
    const entry = readParticipantPaymentHistory(db, 1, 1).items[0];
    assert.equal(historyAmount(entry.before, 'amount_due'), '記録なし');
    assert.equal(historyAmount(entry.before, 'paid_amount'), '未確認');
    assert.equal(historyAmount(entry.after, 'paid_amount'), '¥0');
    assert.equal(historyAmount({ amount_due: null }, 'amount_due'), '未設定');
    assert.equal(historyAmount({ amount_due: 0 }, 'amount_due'), '¥0');
    assert.equal(entry.details_unavailable, false);
    assert.ok(!JSON.stringify(entry).includes('PRIVATE'));
    assert.ok(!JSON.stringify(entry).includes('private@example.invalid'));
  } finally { db.close(); }
});

test('malformed historical values stay unavailable without changing stored records or exposing raw text', () => {
  const { db, insert } = fixture();
  try {
    insert(payment, { amount_due: -1, paid_amount: 'PRIVATE_RAW', payment_status: 'invalid', payment_method: 'invalid' });
    insert(null, payment);
    db.prepare('UPDATE participant_payment_history SET before_json=?,after_json=? WHERE id=2').run('PRIVATE_INVALID_JSON', '[]');
    const records = db.prepare('SELECT * FROM participant_payment_history').all();
    const result = readParticipantPaymentHistory(db, 1, 1);
    assert(result.items.every(item => item.details_unavailable));
    assert.equal(result.items[0].kind, 'updated');
    assert.equal(result.items[0].before, null);
    assert.equal(result.items[0].after, null);
    assert.deepEqual(result.items[1].after, {});
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
    assert.deepEqual(db.prepare('SELECT * FROM participant_payment_history').all(), records);
  } finally { db.close(); }
});

test('cursor validation and history timestamps do not guess invalid values', () => {
  assert.equal(parseHistoryCursor(undefined), null);
  assert.equal(parseHistoryCursor(null), null);
  assert.equal(parseHistoryCursor('123'), 123);
  for (const invalid of ['', '0', '-1', '1.5', '01', '1 OR 1=1', ['1'], 1, String(Number.MAX_SAFE_INTEGER + 1)]) assert.throws(() => parseHistoryCursor(invalid));
  assert.match(historyDate('2026-12-02T15:30:00.000Z'), /2026\/12\/03.*00:30:00/);
  assert.equal(historyDate('invalid'), '日時の記録なし');
  const { db } = fixture();
  try { for (const invalid of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => readParticipantPaymentHistory(db, 1, 1, invalid), { status: 400 }); }
  finally { db.close(); }
});
