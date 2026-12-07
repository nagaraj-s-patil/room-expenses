'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { splitEqual, computeBalances, suggestSettlements, parseAmount, fmtMoney } = require('../lib/calc');
const T = require('../lib/time');

const users = [{ id: 1, name: 'Nagaraj', active: 1 }, { id: 2, name: 'Vijay', active: 1 }, { id: 3, name: 'Raghavendra', active: 1 }];
const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

test('splitEqual never loses or invents a paisa', () => {
  for (const total of [1, 2, 3, 100, 9000, 10001, 999999]) for (const n of [1, 2, 3]) {
    const out = splitEqual(total, [1, 2, 3].slice(0, n), total);
    assert.equal(sum(out), total, `total ${total} over ${n}`);
  }
});

test('splitEqual 100 rupees over 3 gives 33.34 / 33.33 / 33.33 and rotates the extra paisa', () => {
  const a = splitEqual(10000, [1, 2, 3], 0), b = splitEqual(10000, [1, 2, 3], 1);
  assert.deepEqual(Object.values(a).sort(), [3333, 3333, 3334]);
  assert.notDeepEqual(a, b);
});

test('spec example: Nagaraj pays Rs 90 for eggs, shared by all', () => {
  const bal = computeBalances(users, [{ id: 1, amount: 9000, paidBy: 1, sharedWith: [1, 2, 3] }], []);
  const by = Object.fromEntries(bal.map(b => [b.name, b]));
  assert.equal(by.Nagaraj.paid, 9000); assert.equal(by.Nagaraj.share, 3000); assert.equal(by.Nagaraj.balance, 6000);
  assert.equal(by.Vijay.balance, -3000); assert.equal(by.Raghavendra.balance, -3000);
  assert.deepEqual(suggestSettlements(bal).map(s => [s.from, s.to, s.amount]).sort(), [[2, 1, 3000], [3, 1, 3000]]);
});

test('different sharing: bread Rs 70 shared by two only', () => {
  const bal = computeBalances(users, [{ id: 5, amount: 7000, paidBy: 2, sharedWith: [1, 2] }], []);
  const by = Object.fromEntries(bal.map(b => [b.name, b]));
  assert.equal(by.Raghavendra.share, 0); assert.equal(by.Nagaraj.balance, -3500); assert.equal(by.Vijay.balance, 3500);
});

test('only PAID payments change balances; pending does not', () => {
  const ex = [{ id: 1, amount: 9000, paidBy: 1, sharedWith: [1, 2, 3] }];
  const pend = computeBalances(users, ex, [{ from: 2, to: 1, amount: 3000, status: 'pending' }]);
  assert.equal(pend.find(b => b.id === 2).balance, -3000);
  const paid = computeBalances(users, ex, [{ from: 2, to: 1, amount: 3000, status: 'paid' }]);
  assert.equal(paid.find(b => b.id === 2).balance, 0); assert.equal(paid.find(b => b.id === 2).status, 'settled');
  assert.equal(paid.find(b => b.id === 1).balance, 3000);
});

test('balances always sum to zero and applying suggestions settles everyone (randomised)', () => {
  let seed = 12345; const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 300; round++) {
    const exps = Array.from({ length: 1 + rnd(12) }, (_, i) => {
      const sh = [1, 2, 3].filter(() => rnd(3) > 0); if (!sh.length) sh.push(1 + rnd(3));
      return { id: i + 1, amount: 1 + rnd(50000), paidBy: 1 + rnd(3), sharedWith: sh };
    });
    const bal = computeBalances(users, exps, []);
    assert.equal(bal.reduce((a, b) => a + b.balance, 0), 0);
    const sug = suggestSettlements(bal);
    assert.ok(sug.length <= 2);
    const after = computeBalances(users, exps, sug.map(s => ({ ...s, status: 'paid' })));
    assert.ok(after.every(b => b.balance === 0), 'all settled after paying suggestions');
  }
});

test('parseAmount', () => {
  assert.equal(parseAmount('60'), 6000); assert.equal(parseAmount('60.5'), 6050); assert.equal(parseAmount(33.33), 3333);
  assert.equal(parseAmount('1,250.75'), 125075);
  for (const bad of ['', '0', '-5', 'abc', '1.234', '12e3', null, undefined, '99999999']) assert.equal(parseAmount(bad), null, String(bad));
});

test('fmtMoney uses Indian grouping', () => {
  assert.equal(fmtMoney(12345678), '₹1,23,456.78'); assert.equal(fmtMoney(6000), '₹60.00');
});

test('time helpers round-trip in Asia/Kolkata and reject impossible dates', () => {
  const ms = T.zonedToEpoch('2026-12-06T08:30', 'Asia/Kolkata');
  assert.equal(new Date(ms).toISOString(), '2026-12-06T03:00:00.000Z');
  assert.equal(T.toLocalInput(ms, 'Asia/Kolkata'), '2026-12-06T08:30');
  assert.equal(T.zonedToEpoch('2026-02-31T10:00', 'Asia/Kolkata'), null);
  assert.equal(T.zonedToEpoch('2026-12-06T25:00', 'Asia/Kolkata'), null);
  assert.equal(T.zonedToEpoch('garbage', 'Asia/Kolkata'), null);
  assert.ok(T.validZone('Asia/Kolkata')); assert.ok(!T.validZone('Mars/Base'));
});
