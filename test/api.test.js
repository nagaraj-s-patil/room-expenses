'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dbm = require('../lib/db');
const { createApp, bootstrapAdmin } = require('../server');

let server, base, db;
const ENV = { ADMIN_EMAIL: 'admin@example.com', ADMIN_NAME: 'Nagaraj', ADMIN_PASSWORD: 'admin-pass-1' };

class Client {
  constructor() { this.cookie = ''; }
  async call(method, path, body, headers = {}) {
    const res = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json, headers: res.headers };
  }
  get(p) { return this.call('GET', p); }
  post(p, b) { return this.call('POST', p, b || {}); }
  put(p, b) { return this.call('PUT', p, b || {}); }
  del(p) { return this.call('DELETE', p); }
  async login(email, password) { const r = await this.post('/api/login', { email, password }); assert.equal(r.status, 200, JSON.stringify(r.body)); return this; }
}

test.before(async () => {
  db = dbm.open(':memory:');
  bootstrapAdmin(db, ENV);
  server = http.createServer(createApp(db, { ...ENV }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => { server.close(); });

let admin, vijay, raghu, ids = {}, items = {};

test('admin signs in; unauthenticated requests are refused', async () => {
  assert.equal((await new Client().get('/api/summary')).status, 401);
  const bad = await new Client().post('/api/login', { email: 'admin@example.com', password: 'wrong' });
  assert.equal(bad.status, 401);
  admin = await new Client().login('ADMIN@example.com', 'admin-pass-1'); // email is case-insensitive
  const b = (await admin.get('/api/bootstrap')).body;
  assert.equal(b.me.role, 'admin'); ids.nagaraj = b.me.id;
  assert.deepEqual(b.items.map(i => i.name).sort(), ['Banana', 'Eggs']);
  b.items.forEach(i => { items[i.name] = i.id; });
});

test('CSRF guard: writes without the custom header are refused', async () => {
  const r = await fetch(base + '/api/expenses', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: admin.cookie }, body: '{}' });
  assert.equal(r.status, 403);
});

test('session cookie is HttpOnly and SameSite', async () => {
  const r = await new Client().post('/api/login', { email: 'admin@example.com', password: 'admin-pass-1' });
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Lax/);
});

test('admin adds people (temp password, forced change) and items', async () => {
  const v = await admin.post('/api/admin/users', { name: 'Vijay', email: 'Vijay@Example.com' });
  assert.equal(v.status, 201); assert.equal(v.body.user.email, 'vijay@example.com'); assert.ok(v.body.tempPassword.length >= 8);
  ids.vijay = v.body.user.id;
  const r = await admin.post('/api/admin/users', { name: 'Raghavendra', email: 'raghu@example.com' });
  ids.raghu = r.body.user.id;
  assert.equal((await admin.post('/api/admin/users', { name: 'Dup', email: 'vijay@example.com' })).status, 409);
  assert.equal((await admin.post('/api/admin/users', { name: 'X', email: 'not-an-email' })).status, 400);

  vijay = await new Client().login('vijay@example.com', v.body.tempPassword);
  assert.equal((await vijay.get('/api/summary')).status, 403, 'blocked until password changed');
  assert.equal((await vijay.get('/api/bootstrap')).body.me.mustChangePw, true);
  assert.equal((await vijay.post('/api/change-password', { currentPassword: v.body.tempPassword, newPassword: 'short' })).status, 400);
  assert.equal((await vijay.post('/api/change-password', { currentPassword: v.body.tempPassword, newPassword: 'vijay-pass-1' })).status, 200);
  assert.equal((await vijay.get('/api/summary')).status, 200);
  raghu = await new Client().login('raghu@example.com', r.body.tempPassword);
  await raghu.post('/api/change-password', { currentPassword: r.body.tempPassword, newPassword: 'raghu-pass-1' });

  assert.equal((await admin.post('/api/admin/items', { name: 'Milk' })).status, 201);
  assert.equal((await admin.post('/api/admin/items', { name: 'milk' })).status, 409, 'case-insensitive duplicate');
});

test('members cannot use admin endpoints', async () => {
  for (const [m, p, b] of [['POST', '/api/admin/users', { name: 'Z', email: 'z@e.com' }], ['POST', '/api/admin/items', { name: 'Z' }],
    ['PUT', '/api/admin/settings', { groupName: 'Z' }], ['PUT', `/api/admin/users/${ids.nagaraj}`, { role: 'member' }]]) {
    const r = await vijay.call(m, p, b); assert.equal(r.status, 403, p);
  }
});

test('expense: time auto-assigned, entered-by & paid-by auto-detected from login', async () => {
  const before = Date.now();
  const r = await vijay.post('/api/expenses', { itemId: items.Eggs, amount: '90' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.enteredBy, ids.vijay); assert.equal(r.body.paidBy, ids.vijay);
  assert.equal(r.body.amount, 9000); assert.equal(r.body.sharedWith.length, 3, 'defaults to everyone');
  assert.ok(r.body.occurredAt >= before - 1000 && r.body.occurredAt <= Date.now() + 1000);
  assert.equal(r.body.ref, 'EXP-0001'); ids.e1 = r.body.id;
  assert.equal(r.body.canEdit, true); assert.equal(r.body.editsLeft, 1);
});

test('expense: custom time, other payer, partial sharing; validation', async () => {
  const r = await raghu.post('/api/expenses', { itemId: items.Banana, amount: 60, paidBy: ids.nagaraj, sharedWith: [ids.nagaraj, ids.raghu], occurredAt: '2026-12-06T08:30', notes: 'Morning' });
  assert.equal(r.status, 201); assert.equal(r.body.enteredBy, ids.raghu); assert.equal(r.body.paidBy, ids.nagaraj);
  assert.equal(new Date(r.body.occurredAt).toISOString(), '2026-12-06T03:00:00.000Z');
  ids.e2 = r.body.id;
  const base1 = { itemId: items.Eggs, amount: 10 };
  for (const [label, patch] of [['zero', { amount: 0 }], ['text', { amount: 'abc' }], ['3 decimals', { amount: '1.234' }], ['bad item', { itemId: 999 }],
    ['future', { occurredAt: '2099-01-01T10:00' }], ['impossible date', { occurredAt: '2026-02-31T10:00' }], ['no sharers', { sharedWith: [] }],
    ['unknown sharer', { sharedWith: [999] }], ['unknown payer', { paidBy: 999 }], ['long note', { notes: 'x'.repeat(201) }]]) {
    assert.equal((await vijay.post('/api/expenses', { ...base1, ...patch })).status, 400, label);
  }
});

test('one-time edit: own entry once, then locked; others never; admin always; unlock restores', async () => {
  const e = (await vijay.get('/api/expenses')).body.find(x => x.id === ids.e1);
  const put = (c, body) => c.put(`/api/expenses/${ids.e1}`, { itemId: e.itemId, amount: e.amount / 100, paidBy: e.paidBy, sharedWith: e.sharedWith, notes: e.notes, ...body });
  assert.equal((await put(raghu, { amount: 95 })).status, 403, "cannot edit someone else's entry");
  const first = await put(vijay, { amount: 95, notes: 'corrected' });
  assert.equal(first.status, 200, JSON.stringify(first.body)); assert.equal(first.body.amount, 9500);
  assert.equal(first.body.editsLeft, 0); assert.equal(first.body.canEdit, false);
  const second = await put(vijay, { amount: 99 });
  assert.equal(second.status, 403); assert.match(second.body.error, /one-time edit/);
  assert.equal((await put(admin, { amount: 100 })).status, 200, 'admin can adjust anything');
  assert.equal((await put(vijay, { amount: 101 })).status, 403, 'admin edit does not give member more edits');
  assert.equal((await admin.post(`/api/expenses/${ids.e1}/unlock`)).status, 200);
  assert.equal((await put(vijay, { amount: 90 })).status, 200, 'works again after unlock');
});

test('unchanged save does not burn the one-time edit', async () => {
  const x = (await raghu.get('/api/expenses')).body.find(r => r.id === ids.e2);
  const same = { itemId: x.itemId, amount: x.amount / 100, paidBy: x.paidBy, sharedWith: x.sharedWith, notes: x.notes, occurredAt: '2026-12-06T08:30' };
  const r = await raghu.put(`/api/expenses/${ids.e2}`, same);
  assert.equal(r.status, 200); assert.equal(r.body.editsLeft, 1);
});

test('members cannot delete; admin soft-deletes and balances follow', async () => {
  assert.equal((await vijay.del(`/api/expenses/${ids.e2}`)).status, 403);
  const before = (await admin.get('/api/summary')).body;
  assert.equal(before.total, 9000 + 6000);
  assert.equal((await admin.del(`/api/expenses/${ids.e2}`)).status, 200);
  assert.equal((await admin.get('/api/summary')).body.total, 9000);
  assert.ok(!(await admin.get('/api/expenses')).body.some(x => x.id === ids.e2));
});

test('summary matches the spec example (Vijay pays 90, all share 30)', async () => {
  const s = (await admin.get('/api/summary')).body;
  const by = Object.fromEntries(s.balances.map(b => [b.name, b]));
  assert.equal(by.Vijay.balance, 6000); assert.equal(by.Nagaraj.balance, -3000); assert.equal(by.Raghavendra.balance, -3000);
  assert.deepEqual(s.suggestions.map(x => [x.fromName, x.toName, x.amount]).sort(), [['Nagaraj', 'Vijay', 3000], ['Raghavendra', 'Vijay', 3000]]);
  assert.equal(s.byItem[0].name, 'Eggs');
});

test('payments: pending changes nothing, paid settles, only admin can undo a paid payment', async () => {
  const mk = await admin.post('/api/payments', { from: ids.nagaraj, to: ids.vijay, amount: 30, status: 'pending' });
  assert.equal(mk.status, 201); const pid = mk.body.id;
  assert.equal((await admin.get('/api/summary')).body.owedTotal, 6000, 'pending does not change balances');
  assert.equal((await raghu.put(`/api/payments/${pid}`, { status: 'paid' })).status, 403, 'unrelated member cannot touch it');
  assert.equal((await vijay.put(`/api/payments/${pid}`, { status: 'paid', notes: 'UPI received' })).status, 200, 'receiver can confirm');
  let s = (await admin.get('/api/summary')).body;
  assert.equal(s.balances.find(b => b.name === 'Nagaraj').balance, 0); assert.equal(s.owedTotal, 3000);
  assert.equal((await vijay.put(`/api/payments/${pid}`, { status: 'pending' })).status, 403);
  assert.equal((await vijay.put(`/api/payments/${pid}`, { amount: 1 })).status, 200, 'non-admins cannot change amount (field ignored)');
  assert.equal((await admin.get('/api/payments')).body.find(p => p.id === pid).amount, 3000);
  assert.equal((await raghu.post('/api/payments', { from: ids.nagaraj, to: ids.vijay, amount: 5, status: 'paid' })).status, 403, 'cannot fabricate payments between others');
  assert.equal((await raghu.post('/api/payments', { from: ids.raghu, to: ids.raghu, amount: 5 })).status, 400);
  const r2 = await raghu.post('/api/payments', { from: ids.raghu, to: ids.vijay, amount: '30', status: 'paid', notes: 'cash' });
  assert.equal(r2.status, 201);
  s = (await admin.get('/api/summary')).body;
  assert.ok(s.balances.every(b => b.status === 'settled') && s.suggestions.length === 0);
  assert.equal((await admin.put(`/api/payments/${pid}`, { status: 'pending' })).status, 200, 'admin can revert');
  assert.equal((await admin.get('/api/summary')).body.owedTotal, 3000);
  assert.equal((await admin.del(`/api/payments/${pid}`)).status, 200);
});

test('audit log records who, what, previous and new value', async () => {
  const log = (await vijay.get('/api/audit?limit=200')).body;
  const edit = log.find(l => l.ref === 'EXP-0001' && l.field === 'Amount' && l.newValue === '₹95.00');
  assert.ok(edit, 'amount change logged'); assert.equal(edit.oldValue, '₹90.00'); assert.match(edit.actor, /Vijay \(vijay@example.com\)/); assert.equal(edit.action, 'Modified');
  assert.ok(log.find(l => l.ref === 'EXP-0001' && l.action === 'Created'));
  assert.ok(log.find(l => l.ref === 'EXP-0002' && l.action === 'Deleted'));
  assert.ok(log.find(l => l.entity === 'user' && l.action === 'Created'));
  assert.ok(log.find(l => l.field === 'Status' && l.oldValue === 'pending' && l.newValue === 'paid'));
  assert.ok(log.every(l => l.ts > 0));
});

test('admin guards: last admin cannot be demoted/deactivated; deactivation kills sessions', async () => {
  assert.equal((await admin.put(`/api/admin/users/${ids.nagaraj}`, { role: 'member' })).status, 400);
  assert.equal((await admin.put(`/api/admin/users/${ids.nagaraj}`, { active: false })).status, 400);
  const off = await admin.put(`/api/admin/users/${ids.raghu}`, { active: false });
  assert.equal(off.status, 200);
  assert.equal((await raghu.get('/api/summary')).status, 401, 'session ended');
  assert.equal((await new Client().post('/api/login', { email: 'raghu@example.com', password: 'raghu-pass-1' })).status, 401);
  assert.equal((await vijay.post('/api/expenses', { itemId: items.Eggs, amount: 10, paidBy: ids.raghu })).status, 400, 'inactive person cannot be picked');
  const back = await admin.put(`/api/admin/users/${ids.raghu}`, { active: true, resetPassword: true });
  assert.ok(back.body.tempPassword);
  raghu = await new Client().login('raghu@example.com', back.body.tempPassword);
});

test('admin settings: member edit limit applies; items can be hidden but old expenses keep them', async () => {
  assert.equal((await admin.put('/api/admin/settings', { memberEditLimit: 2 })).body.memberEditLimit, 2);
  assert.equal((await admin.put('/api/admin/settings', { timezone: 'Mars/Base' })).status, 400);
  assert.equal((await admin.put('/api/admin/settings', { memberEditLimit: 99 })).status, 400);
  await admin.put('/api/admin/settings', { memberEditLimit: 1 });
  await admin.put(`/api/admin/items/${items.Banana}`, { active: false });
  assert.ok(!(await vijay.get('/api/bootstrap')).body.items.some(i => i.name === 'Banana'), 'hidden from members');
  assert.equal((await vijay.post('/api/expenses', { itemId: items.Banana, amount: 10 })).status, 400);
  await admin.put(`/api/admin/items/${items.Banana}`, { name: 'Bananas', active: true });
});

test('CSV export neutralises spreadsheet formulas', async () => {
  await admin.post('/api/expenses', { itemId: items.Eggs, amount: 12, notes: '=HYPERLINK("http://evil")' });
  const r = await admin.get('/api/export/expenses.csv');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.match(r.body, /Expense ID,Date,Time,Item/); assert.ok(!/(^|,)=HYPERLINK/m.test(r.body)); assert.match(r.body, /'=HYPERLINK/);
});

test('backup download: admin only, real SQLite file, logged', async () => {
  assert.equal((await vijay.get('/api/admin/backup')).status, 403);
  assert.equal((await new Client().get('/api/admin/backup')).status, 401);
  const r = await admin.get('/api/admin/backup');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /room-expenses-backup-\d{4}-\d{2}-\d{2}\.db/);
  assert.ok(String(r.body).startsWith('SQLite format 3'));
  assert.ok((await admin.get('/api/audit?limit=20')).body.some(l => l.entity === 'backup' && l.action === 'Downloaded'));
});

test('login rate limit and static safety', async () => {
  const c = new Client(); let last;
  for (let i = 0; i < 9; i++) last = await c.post('/api/login', { email: 'nobody@example.com', password: 'x' });
  assert.equal(last.status, 429);
  const t = await fetch(base + '/..%2f..%2fserver.js'); assert.equal(t.status, 404);
  const h = await fetch(base + '/healthz'); assert.equal(h.status, 200);
});
