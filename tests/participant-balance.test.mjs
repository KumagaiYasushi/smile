import assert from 'node:assert/strict';
import test from 'node:test';
import { paymentDifferenceLabel } from '../lib/participant-balance.ts';

const payment = { amount_due: 10000, paid_amount: 8800, payment_status: 'paid', payment_confirmed_at: '2026-12-02T00:00:00.000Z' };

test('payment comparison distinguishes shortfalls, excess payments and equal amounts', () => {
  assert.equal(paymentDifferenceLabel(payment), '不足：¥1,200');
  assert.equal(paymentDifferenceLabel({ ...payment, amount_due: 8000 }), '過入金：¥800');
  assert.equal(paymentDifferenceLabel({ ...payment, amount_due: 8800 }), '差額なし（¥0）');
});

test('missing amounts and legacy paid flags never imply zero or confirmed payment', () => {
  assert.equal(paymentDifferenceLabel({ ...payment, amount_due: null }), '差額：請求額未設定');
  assert.equal(paymentDifferenceLabel({ ...payment, paid_amount: null }), '差額：入金額未確認');
  assert.equal(paymentDifferenceLabel({ ...payment, amount_due: null, paid_amount: null }), '差額：請求額未設定');
  assert.equal(paymentDifferenceLabel({ ...payment, payment_confirmed_at: null }), '差額：入金額未確認');
  assert.equal(paymentDifferenceLabel({ ...payment, payment_status: 'unpaid' }), '差額：入金額未確認');
});

test('explicit zero amounts are compared while unset amounts stay unknown', () => {
  assert.equal(paymentDifferenceLabel({ ...payment, amount_due: 0 }), '過入金：¥8,800');
  assert.equal(paymentDifferenceLabel({ ...payment, paid_amount: 0 }), '不足：¥10,000');
  assert.equal(paymentDifferenceLabel({ ...payment, amount_due: 0, paid_amount: 0 }), '差額なし（¥0）');
  assert.equal(paymentDifferenceLabel({ ...payment, amount_due: 0, paid_amount: null }), '差額：入金額未確認');
});

test('comparison preserves the application and handles the accepted integer limits', () => {
  const record = Object.freeze({ ...payment, amount_due: Number.MAX_SAFE_INTEGER, paid_amount: 0, receipt_number: 'SYNTHETIC-001' });
  const before = { ...record };
  assert.equal(paymentDifferenceLabel(record), '不足：¥9,007,199,254,740,991');
  assert.equal(paymentDifferenceLabel({ ...record, amount_due: 0, paid_amount: Number.MAX_SAFE_INTEGER }), '過入金：¥9,007,199,254,740,991');
  assert.deepEqual(record, before);
});
