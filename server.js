'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const dbm = require('./lib/db');
const auth = require('./lib/auth');
const calc = require('./lib/calc');
const T = require('./lib/time');
const { createSync } = require('./lib/gh-sync');

const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = m => new HttpError(400, m);
const forbidden = m => new HttpError(403, m || 'You are not allowed to do that.');
const notFound = m => new HttpError(404, m || 'Not found.');
const conflict = m => new HttpError(409, m);

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const expId = id => 'EXP-' + String(id).padStart(4, '0');

function tempPassword() {
  const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 10 }, () => a[crypto.randomInt(a.length)]).join('');
}

function bootstrapAdmin(db, env) {
  if (db.prepare('SELECT COUNT(*) n FROM users').get().n > 0) return null;
  const email = String(env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new Error('First start: set ADMIN_EMAIL (and optionally ADMIN_NAME, ADMIN_PASSWORD) so the admin account can be created.');
  const provided = env.ADMIN_PASSWORD && String(env.ADMIN_PASSWORD);
  if (provided && auth.passwordProblem(provided)) throw new Error('ADMIN_PASSWORD: ' + auth.passwordProblem(provided));
  const pw = provided || tempPassword();
  dbm.tx(db, () => {
    const r = db.prepare('INSERT INTO users(name,email,pw_hash,role,active,must_change_pw,created_at) VALUES(?,?,?,?,1,?,?)')
      .run(String(env.ADMIN_NAME || 'Admin').trim() || 'Admin', email, auth.hashPassword(pw), 'admin', provided ? 0 : 1, Date.now());
    const ins = db.prepare('INSERT OR IGNORE INTO items(name) VALUES(?)');
    ['Banana', 'Eggs'].forEach(n => ins.run(n));
    dbm.audit(db, null, 'user', Number(r.lastInsertRowid), 'Created', null, null, `Admin account ${email}`);
  });
  return provided ? null : pw;
}

function createApp(db, env = process.env, hooks = {}) {
  const trustProxy = env.TRUST_PROXY === '1';
  const hits = new Map();
  const hit = (key, max, windowMs) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    let e = hits.get(key);
    if (!e || e.reset < now) { e = { n: 0, reset: now + windowMs }; hits.set(key, e); }
    return ++e.n <= max;
  };
  const clientIp = req => (trustProxy && req.headers['x-forwarded-for']
    ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress) || 'unknown';
  const isHttps = req => env.COOKIE_SECURE === '1' || !!req.socket.encrypted || (trustProxy && req.headers['x-forwarded-proto'] === 'https');

  const getUser = id => db.prepare('SELECT * FROM users WHERE id=?').get(id);
  const settingsNow = () => dbm.getSettings(db);
  const actorOf = u => ({ id: u.id, name: u.name, email: u.email });
  const userName = id => (getUser(id) || {}).name || '?';

  // ------------------------------------------------------------ data access
  function expenseRows() {
    return db.prepare(`
      SELECT e.*, i.name AS item_name, pb.name AS paid_by_name, eb.name AS entered_by_name, ub.name AS updated_by_name,
        (SELECT GROUP_CONCAT(user_id) FROM expense_shares s WHERE s.expense_id = e.id) AS shares
      FROM expenses e
      JOIN items i ON i.id = e.item_id JOIN users pb ON pb.id = e.paid_by
      JOIN users eb ON eb.id = e.entered_by JOIN users ub ON ub.id = e.updated_by
      WHERE e.deleted = 0 ORDER BY e.occurred_at DESC, e.id DESC`).all().map(r => ({
      id: r.id, ref: expId(r.id), occurredAt: r.occurred_at, itemId: r.item_id, item: r.item_name, amount: r.amount_paise,
      paidBy: r.paid_by, paidByName: r.paid_by_name, sharedWith: (r.shares || '').split(',').filter(Boolean).map(Number),
      notes: r.notes, enteredBy: r.entered_by, enteredByName: r.entered_by_name, createdAt: r.created_at,
      updatedAt: r.updated_at, updatedByName: r.updated_by_name, memberEdits: r.edit_count,
    }));
  }
  function decorate(rows, me, limit) {
    return rows.map(e => {
      const own = e.enteredBy === me.id;
      const left = Math.max(0, limit - e.memberEdits);
      return { ...e, sharedWithNames: e.sharedWith.map(userName), canEdit: me.role === 'admin' || (own && left > 0), editsLeft: me.role === 'admin' ? null : (own ? left : 0) };
    });
  }
  function paymentRows() {
    return db.prepare(`
      SELECT p.*, f.name fn, t.name tn, c.name cn FROM payments p
      JOIN users f ON f.id = p.from_user JOIN users t ON t.id = p.to_user JOIN users c ON c.id = p.created_by
      WHERE p.deleted = 0 ORDER BY COALESCE(p.paid_at, p.created_at) DESC, p.id DESC`).all().map(r => ({
      id: r.id, from: r.from_user, fromName: r.fn, to: r.to_user, toName: r.tn, amount: r.amount_paise, status: r.status,
      paidAt: r.paid_at, notes: r.notes, createdByName: r.cn, createdAt: r.created_at,
    }));
  }

  // ------------------------------------------------------------ validation
  function parseWhen(input, tz, existingMs) {
    if (input === undefined || input === null || input === '') return existingMs ?? Date.now();
    if (existingMs !== undefined && String(input) === T.toLocalInput(existingMs, tz)) return existingMs; // unchanged to the minute
    const ms = T.zonedToEpoch(input, tz);
    if (ms === null) throw bad('Date/time is not valid.');
    if (ms < Date.UTC(2020, 0, 1)) throw bad('Date is too old.');
    if (ms > Date.now() + 864e5) throw bad('Date/time cannot be in the future.');
    return ms;
  }

  function cleanExpense(body, user, existing) {
    const tz = settingsNow().timezone;
    const item = db.prepare('SELECT * FROM items WHERE id=?').get(Number(body.itemId));
    if (!item || (!item.active && !(existing && existing.itemId === item.id))) throw bad('Pick a valid item.');
    const amount = calc.parseAmount(body.amount);
    if (!amount) throw bad('Enter an amount greater than 0 (up to 2 decimals).');
    const paidById = body.paidBy === undefined || body.paidBy === '' ? (existing ? existing.paidBy : user.id) : Number(body.paidBy);
    const payer = getUser(paidById);
    if (!payer || (!payer.active && !(existing && existing.paidBy === payer.id))) throw bad('Pick who paid.');
    let shared;
    if (body.sharedWith === undefined) {
      shared = existing ? existing.sharedWith : db.prepare('SELECT id FROM users WHERE active=1').all().map(r => r.id);
    } else {
      if (!Array.isArray(body.sharedWith)) throw bad('Shared between must be a list.');
      shared = [...new Set(body.sharedWith.map(Number))];
    }
    if (!shared.length) throw bad('Pick at least one person to share with.');
    for (const id of shared) {
      const u = getUser(id);
      if (!u || (!u.active && !(existing && existing.sharedWith.includes(id)))) throw bad('Shared between has an unknown person.');
    }
    const notes = String(body.notes ?? '').trim();
    if (notes.length > 200) throw bad('Notes can be at most 200 characters.');
    return { itemId: item.id, item: item.name, amount, paidBy: payer.id, sharedWith: shared.sort((a, b) => a - b), notes,
      occurredAt: parseWhen(body.occurredAt, tz, existing ? existing.occurredAt : undefined) };
  }

  const names = ids => ids.map(userName).sort().join(', ');
  function describeExpense(x, tz) {
    return `${x.item} ${calc.fmtMoney(x.amount)} | paid by ${userName(x.paidBy)} | shared: ${names(x.sharedWith)} | ${calc.fmtDateTime(x.occurredAt, tz)}${x.notes ? ' | ' + x.notes : ''}`;
  }

  // ----------------------------------------------------------------- routes
  const routes = [];
  const route = (method, pattern, opts, fn) =>
    routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), opts, fn });
  const loggedIn = { auth: true }, adminOnly = { auth: true, admin: true }, open = {};

  route('GET', '/healthz', open, () => ({ ok: true }));

  route('POST', '/api/login', open, c => {
    const email = String(c.body.email || '').trim().toLowerCase(), pw = String(c.body.password || '');
    const ip = clientIp(c.req);
    if (!hit('ip:' + ip, 60, 15 * 6e4) || !hit(`ip+email:${ip}|${email}`, 8, 15 * 6e4)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
    const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    const ok = auth.verifyPassword(pw, u ? u.pw_hash : auth.DUMMY_HASH);
    if (!u || !u.active || !ok) throw new HttpError(401, 'Wrong email or password.');
    hits.delete(`ip+email:${ip}|${email}`);
    c.setSession(auth.createSession(db, u.id));
    dbm.audit(db, actorOf(u), 'user', u.id, 'Login');
    return { ok: true };
  });

  route('POST', '/api/logout', { auth: true, allowMustChange: true }, c => {
    auth.destroySession(db, c.token); c.clearSession(); return { ok: true };
  });

  route('POST', '/api/change-password', { auth: true, allowMustChange: true }, c => {
    const cur = String(c.body.currentPassword || ''), next = String(c.body.newPassword || '');
    if (!auth.verifyPassword(cur, c.user.pw_hash)) throw new HttpError(400, 'Current password is wrong.');
    const p = auth.passwordProblem(next); if (p) throw bad(p);
    if (next === cur) throw bad('New password must be different.');
    db.prepare('UPDATE users SET pw_hash=?, must_change_pw=0 WHERE id=?').run(auth.hashPassword(next), c.user.id);
    auth.destroyUserSessions(db, c.user.id);
    c.setSession(auth.createSession(db, c.user.id));
    dbm.audit(db, actorOf(c.user), 'user', c.user.id, 'Password changed');
    return { ok: true };
  });

  const publicUser = (u, admin) => ({ id: u.id, name: u.name, role: u.role, active: !!u.active, ...(admin ? { email: u.email } : {}) });

  route('GET', '/api/bootstrap', { auth: true, allowMustChange: true }, c => {
    const admin = c.user.role === 'admin';
    return {
      me: { id: c.user.id, name: c.user.name, email: c.user.email, role: c.user.role, mustChangePw: !!c.user.must_change_pw },
      settings: settingsNow(),
      users: db.prepare('SELECT * FROM users ORDER BY id').all().map(u => publicUser(u, admin)),
      items: db.prepare(`SELECT id,name,active FROM items ${admin ? '' : 'WHERE active=1'} ORDER BY name COLLATE NOCASE`).all().map(i => ({ ...i, active: !!i.active })),
    };
  });

  route('GET', '/api/expenses', loggedIn, c => decorate(expenseRows(), c.user, settingsNow().memberEditLimit));

  route('POST', '/api/expenses', loggedIn, c => {
    const x = cleanExpense(c.body, c.user, null), tz = settingsNow().timezone;
    const id = dbm.tx(db, () => {
      const now = Date.now();
      const r = db.prepare('INSERT INTO expenses(occurred_at,item_id,amount_paise,paid_by,notes,entered_by,created_at,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(x.occurredAt, x.itemId, x.amount, x.paidBy, x.notes, c.user.id, now, now, c.user.id);
      const id = Number(r.lastInsertRowid);
      const ins = db.prepare('INSERT INTO expense_shares(expense_id,user_id) VALUES(?,?)');
      x.sharedWith.forEach(u => ins.run(id, u));
      dbm.audit(db, actorOf(c.user), 'expense', id, 'Created', null, null, describeExpense(x, tz));
      return id;
    });
    c.status = 201;
    return decorate(expenseRows(), c.user, settingsNow().memberEditLimit).find(e => e.id === id);
  });

  route('PUT', '/api/expenses/:id', loggedIn, c => {
    const s = settingsNow();
    const existing = expenseRows().find(e => e.id === Number(c.params.id));
    if (!existing) throw notFound('Expense not found.');
    const admin = c.user.role === 'admin';
    if (!admin) {
      if (existing.enteredBy !== c.user.id) throw forbidden('You can only edit expenses you entered.');
      if (existing.memberEdits >= s.memberEditLimit) throw forbidden('You have used your one-time edit for this expense. Ask the admin to change it.');
    }
    const x = cleanExpense(c.body, c.user, existing);
    const changes = [];
    const diff = (field, a, b) => { if (String(a) !== String(b)) changes.push([field, a, b]); };
    diff('Item', existing.item, x.item);
    diff('Amount', calc.fmtMoney(existing.amount), calc.fmtMoney(x.amount));
    diff('Paid By', userName(existing.paidBy), userName(x.paidBy));
    diff('Shared Between', names(existing.sharedWith), names(x.sharedWith));
    diff('Date & Time', calc.fmtDateTime(existing.occurredAt, s.timezone), calc.fmtDateTime(x.occurredAt, s.timezone));
    diff('Notes', existing.notes || '—', x.notes || '—');
    if (changes.length) dbm.tx(db, () => {
      db.prepare('UPDATE expenses SET occurred_at=?,item_id=?,amount_paise=?,paid_by=?,notes=?,updated_at=?,updated_by=?,edit_count=edit_count+? WHERE id=?')
        .run(x.occurredAt, x.itemId, x.amount, x.paidBy, x.notes, Date.now(), c.user.id, admin ? 0 : 1, existing.id);
      db.prepare('DELETE FROM expense_shares WHERE expense_id=?').run(existing.id);
      const ins = db.prepare('INSERT INTO expense_shares(expense_id,user_id) VALUES(?,?)');
      x.sharedWith.forEach(u => ins.run(existing.id, u));
      for (const [f, a, b] of changes) dbm.audit(db, actorOf(c.user), 'expense', existing.id, 'Modified', f, a, b);
    });
    return decorate(expenseRows(), c.user, s.memberEditLimit).find(e => e.id === existing.id);
  });

  route('POST', '/api/expenses/:id/unlock', adminOnly, c => {
    const e = expenseRows().find(r => r.id === Number(c.params.id));
    if (!e) throw notFound('Expense not found.');
    db.prepare('UPDATE expenses SET edit_count=0 WHERE id=?').run(e.id);
    dbm.audit(db, actorOf(c.user), 'expense', e.id, 'Edit unlocked', 'Member edits used', String(e.memberEdits), '0');
    return { ok: true };
  });

  route('DELETE', '/api/expenses/:id', adminOnly, c => {
    const e = expenseRows().find(r => r.id === Number(c.params.id));
    if (!e) throw notFound('Expense not found.');
    dbm.tx(db, () => {
      db.prepare('UPDATE expenses SET deleted=1, updated_at=?, updated_by=? WHERE id=?').run(Date.now(), c.user.id, e.id);
      dbm.audit(db, actorOf(c.user), 'expense', e.id, 'Deleted', null, describeExpense(e, settingsNow().timezone), null);
    });
    return { ok: true };
  });

  route('GET', '/api/summary', loggedIn, () => {
    const s = settingsNow();
    const users = db.prepare('SELECT id,name,active FROM users').all();
    const exps = expenseRows(), pays = paymentRows();
    const all = calc.computeBalances(users, exps.map(e => ({ id: e.id, amount: e.amount, paidBy: e.paidBy, sharedWith: e.sharedWith })),
      pays.map(p => ({ from: p.from, to: p.to, amount: p.amount, status: p.status })));
    const balances = all.filter(b => b.active || b.paid || b.share || b.paidOut || b.received);
    const nm = new Map(users.map(u => [u.id, u.name]));
    const suggestions = calc.suggestSettlements(balances).map(x => ({ ...x, fromName: nm.get(x.from), toName: nm.get(x.to) }));
    const nowKey = calc.monthKey(Date.now(), s.timezone);
    const byItem = {};
    let month = 0, total = 0;
    for (const e of exps) {
      total += e.amount;
      byItem[e.item] = (byItem[e.item] || 0) + e.amount;
      if (calc.monthKey(e.occurredAt, s.timezone) === nowKey) month += e.amount;
    }
    return {
      total, month, count: exps.length, balances, suggestions,
      owedTotal: suggestions.reduce((a, b) => a + b.amount, 0),
      byItem: Object.entries(byItem).map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount),
      pending: pays.filter(p => p.status === 'pending'),
    };
  });

  // --------------------------------------------------------------- payments
  const canTouchPayment = (u, p) => u.role === 'admin' || u.id === p.from || u.id === p.to;
  const payText = p => `${userName(p.from)} → ${userName(p.to)} | ${calc.fmtMoney(p.amount)} | ${p.status}`;
  const getPayment = id => {
    const r = db.prepare('SELECT * FROM payments WHERE id=? AND deleted=0').get(id);
    return r && { id: r.id, from: r.from_user, to: r.to_user, amount: r.amount_paise, status: r.status, paidAt: r.paid_at, notes: r.notes };
  };
  const cleanNote = v => { const n = String(v ?? '').trim(); if (n.length > 200) throw bad('Notes can be at most 200 characters.'); return n; };

  route('GET', '/api/payments', loggedIn, c => paymentRows().map(p => ({ ...p, canEdit: canTouchPayment(c.user, p), canRevert: c.user.role === 'admin' })));

  route('POST', '/api/payments', loggedIn, c => {
    const from = Number(c.body.from), to = Number(c.body.to), amount = calc.parseAmount(c.body.amount);
    if (!getUser(from) || !getUser(to)) throw bad('Pick who pays and who receives.');
    if (from === to) throw bad('Payer and receiver must be different people.');
    if (!amount) throw bad('Enter an amount greater than 0.');
    const status = c.body.status === 'paid' ? 'paid' : 'pending';
    if (!canTouchPayment(c.user, { from, to })) throw forbidden('You can only record payments that you make or receive.');
    const tz = settingsNow().timezone;
    const paidAt = status === 'paid' ? parseWhen(c.body.paidAt, tz) : null;
    const id = dbm.tx(db, () => {
      const now = Date.now();
      const r = db.prepare('INSERT INTO payments(from_user,to_user,amount_paise,status,paid_at,notes,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(from, to, amount, status, paidAt, cleanNote(c.body.notes), c.user.id, now, now);
      dbm.audit(db, actorOf(c.user), 'payment', Number(r.lastInsertRowid), 'Created', null, null, payText({ from, to, amount, status }));
      return Number(r.lastInsertRowid);
    });
    c.status = 201;
    return { id };
  });

  route('PUT', '/api/payments/:id', loggedIn, c => {
    const p = getPayment(Number(c.params.id));
    if (!p) throw notFound('Payment not found.');
    if (!canTouchPayment(c.user, p)) throw forbidden();
    const admin = c.user.role === 'admin', tz = settingsNow().timezone;
    const next = { ...p };
    if (c.body.status !== undefined) {
      if (!['pending', 'paid'].includes(c.body.status)) throw bad('Status must be Pending or Paid.');
      if (p.status === 'paid' && c.body.status === 'pending' && !admin) throw forbidden('Only the admin can change a Paid payment back to Pending.');
      next.status = c.body.status;
    }
    if (c.body.notes !== undefined) next.notes = cleanNote(c.body.notes);
    if (admin) {
      if (c.body.amount !== undefined) { next.amount = calc.parseAmount(c.body.amount); if (!next.amount) throw bad('Enter an amount greater than 0.'); }
      if (c.body.from !== undefined) next.from = Number(c.body.from);
      if (c.body.to !== undefined) next.to = Number(c.body.to);
      if (!getUser(next.from) || !getUser(next.to) || next.from === next.to) throw bad('Pick two different people.');
    }
    if (next.status === 'paid') next.paidAt = c.body.paidAt ? parseWhen(c.body.paidAt, tz) : (p.paidAt || Date.now());
    else next.paidAt = null;
    const changes = [];
    const diff = (f, a, b) => { if (String(a) !== String(b)) changes.push([f, a, b]); };
    diff('Status', p.status, next.status); diff('Amount', calc.fmtMoney(p.amount), calc.fmtMoney(next.amount));
    diff('From', userName(p.from), userName(next.from)); diff('To', userName(p.to), userName(next.to));
    diff('Notes', p.notes || '—', next.notes || '—');
    if (p.paidAt !== next.paidAt && next.status === 'paid' && p.status === 'paid') diff('Settlement date', calc.fmtDateTime(p.paidAt, tz), calc.fmtDateTime(next.paidAt, tz));
    if (changes.length) dbm.tx(db, () => {
      db.prepare('UPDATE payments SET from_user=?,to_user=?,amount_paise=?,status=?,paid_at=?,notes=?,updated_at=? WHERE id=?')
        .run(next.from, next.to, next.amount, next.status, next.paidAt, next.notes, Date.now(), p.id);
      for (const [f, a, b] of changes) dbm.audit(db, actorOf(c.user), 'payment', p.id, 'Modified', f, a, b);
    });
    return { ok: true };
  });

  route('DELETE', '/api/payments/:id', adminOnly, c => {
    const p = getPayment(Number(c.params.id));
    if (!p) throw notFound('Payment not found.');
    dbm.tx(db, () => {
      db.prepare('UPDATE payments SET deleted=1, updated_at=? WHERE id=?').run(Date.now(), p.id);
      dbm.audit(db, actorOf(c.user), 'payment', p.id, 'Deleted', null, payText(p), null);
    });
    return { ok: true };
  });

  // ------------------------------------------------------------------ audit
  route('GET', '/api/audit', loggedIn, c => {
    const limit = Math.min(Math.max(parseInt(c.query.get('limit') || '100', 10) || 100, 1), 500);
    const before = parseInt(c.query.get('before') || '0', 10) || 0;
    const rows = db.prepare(`SELECT * FROM audit_log ${before ? 'WHERE id < ?' : ''} ORDER BY id DESC LIMIT ?`).all(...(before ? [before, limit] : [limit]));
    return rows.map(r => ({ id: r.id, ts: r.ts, actor: r.actor, entity: r.entity, entityId: r.entity_id, ref: r.entity === 'expense' ? expId(r.entity_id) : r.entity === 'payment' ? 'PAY-' + String(r.entity_id).padStart(3, '0') : '', action: r.action, field: r.field, oldValue: r.old_value, newValue: r.new_value }));
  });

  // ----------------------------------------------------------------- export
  const csvCell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  route('GET', '/api/export/expenses.csv', loggedIn, c => {
    const tz = settingsNow().timezone;
    const lines = [['Expense ID', 'Date', 'Time', 'Item', 'Total Amount', 'Paid By', 'Shared Between', 'Notes', 'Entered By', 'Last Updated'].join(',')];
    for (const e of expenseRows().reverse()) {
      const [d, ...t] = calc.fmtDateTime(e.occurredAt, tz).split(' ');
      lines.push([e.ref, d, t.join(' '), e.item, (e.amount / 100).toFixed(2), e.paidByName, e.sharedWith.map(userName).join(' & '), e.notes, e.enteredByName, calc.fmtDateTime(e.updatedAt, tz)].map(csvCell).join(','));
    }
    c.raw = { type: 'text/csv; charset=utf-8', body: '﻿' + lines.join('\r\n') + '\r\n', filename: 'expenses.csv' };
  });

  // ------------------------------------------------------------------ admin
  const cleanName = v => { const n = String(v ?? '').trim(); if (n.length < 1 || n.length > 40) throw bad('Name must be 1 to 40 characters.'); return n; };
  const cleanEmail = v => { const e = String(v ?? '').trim().toLowerCase(); if (!EMAIL_RE.test(e)) throw bad('Enter a valid email address.'); return e; };
  const activeAdmins = () => db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1").get().n;

  route('POST', '/api/admin/users', adminOnly, c => {
    const name = cleanName(c.body.name), email = cleanEmail(c.body.email);
    const role = c.body.role === 'admin' ? 'admin' : 'member';
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw conflict('That email is already registered.');
    const pw = tempPassword();
    const id = dbm.tx(db, () => {
      const r = db.prepare('INSERT INTO users(name,email,pw_hash,role,active,must_change_pw,created_at) VALUES(?,?,?,?,1,1,?)')
        .run(name, email, auth.hashPassword(pw), role, Date.now());
      dbm.audit(db, actorOf(c.user), 'user', Number(r.lastInsertRowid), 'Created', null, null, `${name} <${email}> as ${role}`);
      return Number(r.lastInsertRowid);
    });
    c.status = 201;
    return { user: publicUser(getUser(id), true), tempPassword: pw };
  });

  route('PUT', '/api/admin/users/:id', adminOnly, c => {
    const u = getUser(Number(c.params.id));
    if (!u) throw notFound('Person not found.');
    const b = c.body, n = { name: u.name, email: u.email, role: u.role, active: u.active };
    if (b.name !== undefined) n.name = cleanName(b.name);
    if (b.email !== undefined) {
      n.email = cleanEmail(b.email);
      if (n.email !== u.email && db.prepare('SELECT 1 FROM users WHERE email=?').get(n.email)) throw conflict('That email is already registered.');
    }
    if (b.role !== undefined) { if (!['admin', 'member'].includes(b.role)) throw bad('Role must be admin or member.'); n.role = b.role; }
    if (b.active !== undefined) n.active = b.active ? 1 : 0;
    if (u.role === 'admin' && u.active && (n.role !== 'admin' || !n.active) && activeAdmins() <= 1) throw bad('There must be at least one active admin.');
    let temp = null;
    dbm.tx(db, () => {
      db.prepare('UPDATE users SET name=?,email=?,role=?,active=? WHERE id=?').run(n.name, n.email, n.role, n.active, u.id);
      const log = (f, a, b2) => { if (String(a) !== String(b2)) dbm.audit(db, actorOf(c.user), 'user', u.id, 'Modified', f, String(a), String(b2)); };
      log('Name', u.name, n.name); log('Email', u.email, n.email); log('Role', u.role, n.role);
      log('Active', u.active ? 'yes' : 'no', n.active ? 'yes' : 'no');
      if (b.resetPassword) {
        temp = tempPassword();
        db.prepare('UPDATE users SET pw_hash=?, must_change_pw=1 WHERE id=?').run(auth.hashPassword(temp), u.id);
        dbm.audit(db, actorOf(c.user), 'user', u.id, 'Password reset');
      }
      if (b.resetPassword || !n.active || n.email !== u.email) auth.destroyUserSessions(db, u.id);
    });
    return { user: publicUser(getUser(u.id), true), tempPassword: temp };
  });

  // Admin-only copy of the whole database (works from a phone). Contains password hashes: keep it private.
  route('GET', '/api/admin/backup', adminOnly, c => {
    const tmp = path.join(os.tmpdir(), `backup-${crypto.randomUUID()}.db`);
    let buf;
    try { db.prepare('VACUUM INTO ?').run(tmp); buf = fs.readFileSync(tmp); } finally { fs.rmSync(tmp, { force: true }); }
    dbm.audit(db, actorOf(c.user), 'backup', null, 'Downloaded');
    c.raw = { type: 'application/octet-stream', body: buf, filename: `room-expenses-backup-${new Date().toISOString().slice(0, 10)}.db` };
  });

  route('POST', '/api/admin/items', adminOnly, c => {
    const name = String(c.body.name ?? '').trim();
    if (name.length < 1 || name.length > 40) throw bad('Item name must be 1 to 40 characters.');
    if (db.prepare('SELECT 1 FROM items WHERE name=?').get(name)) throw conflict('That item already exists.');
    const r = db.prepare('INSERT INTO items(name) VALUES(?)').run(name);
    dbm.audit(db, actorOf(c.user), 'item', Number(r.lastInsertRowid), 'Created', null, null, name);
    c.status = 201;
    return { id: Number(r.lastInsertRowid), name, active: true };
  });

  route('PUT', '/api/admin/items/:id', adminOnly, c => {
    const it = db.prepare('SELECT * FROM items WHERE id=?').get(Number(c.params.id));
    if (!it) throw notFound('Item not found.');
    let name = it.name, active = it.active;
    if (c.body.name !== undefined) {
      name = String(c.body.name).trim();
      if (name.length < 1 || name.length > 40) throw bad('Item name must be 1 to 40 characters.');
      const dup = db.prepare('SELECT id FROM items WHERE name=?').get(name);
      if (dup && dup.id !== it.id) throw conflict('That item already exists.');
    }
    if (c.body.active !== undefined) active = c.body.active ? 1 : 0;
    db.prepare('UPDATE items SET name=?, active=? WHERE id=?').run(name, active, it.id);
    if (name !== it.name) dbm.audit(db, actorOf(c.user), 'item', it.id, 'Modified', 'Name', it.name, name);
    if (active !== it.active) dbm.audit(db, actorOf(c.user), 'item', it.id, 'Modified', 'Active', it.active ? 'yes' : 'no', active ? 'yes' : 'no');
    return { id: it.id, name, active: !!active };
  });

  route('PUT', '/api/admin/settings', adminOnly, c => {
    const cur = settingsNow(), b = c.body;
    const changes = [];
    if (b.groupName !== undefined) {
      const g = String(b.groupName).trim();
      if (g.length < 1 || g.length > 40) throw bad('Group name must be 1 to 40 characters.');
      if (g !== cur.groupName) { dbm.setSetting(db, 'group_name', g); changes.push(['Group name', cur.groupName, g]); }
    }
    if (b.memberEditLimit !== undefined) {
      const n = Number(b.memberEditLimit);
      if (!Number.isInteger(n) || n < 0 || n > 10) throw bad('Member edit limit must be a whole number from 0 to 10.');
      if (n !== cur.memberEditLimit) { dbm.setSetting(db, 'member_edit_limit', n); changes.push(['Member edit limit', String(cur.memberEditLimit), String(n)]); }
    }
    if (b.timezone !== undefined) {
      if (!T.validZone(String(b.timezone))) throw bad('Unknown time zone. Example: Asia/Kolkata');
      if (b.timezone !== cur.timezone) { dbm.setSetting(db, 'timezone', b.timezone); changes.push(['Time zone', cur.timezone, b.timezone]); }
    }
    for (const [f, a, v] of changes) dbm.audit(db, actorOf(c.user), 'settings', null, 'Modified', f, a, v);
    return settingsNow();
  });

  // ---------------------------------------------------------------- handler
  const SEC = {
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
  };

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { ...SEC, ...headers });
    res.end(body);
  }
  const sendJson = (res, status, obj, headers) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });

  function serveStatic(req, res, pathname) {
    let rel = pathname === '/' ? '/index.html' : pathname;
    let file;
    try { file = path.normalize(path.join(PUBLIC, decodeURIComponent(rel))); } catch { return sendJson(res, 400, { error: 'Bad request.' }); }
    if (!file.startsWith(PUBLIC + path.sep)) return sendJson(res, 404, { error: 'Not found.' });
    fs.readFile(file, (err, data) => {
      if (err) return sendJson(res, 404, { error: 'Not found.' });
      send(res, 200, data, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    });
  }

  return function handler(req, res) {
    const url = new URL(req.url, 'http://x');
    const isApi = url.pathname.startsWith('/api/') || url.pathname === '/healthz';
    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' });
      return serveStatic(req, res, url.pathname);
    }
    const chunks = []; let size = 0, dead = false;
    req.on('data', d => { size += d.length; if (size > 100_000) { dead = true; sendJson(res, 413, { error: 'Request too large.' }); req.destroy(); } else chunks.push(d); });
    req.on('end', () => {
      if (dead) return;
      const ctx = { req, res, query: url.searchParams, params: {}, body: {}, status: 200, user: null, token: null, raw: null,
        setSession: t => { ctx.cookie = `sid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${auth.SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`; },
        clearSession: () => { ctx.cookie = `sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${isHttps(req) ? '; Secure' : ''}`; } };
      try {
        const method = req.method === 'HEAD' ? 'GET' : req.method;
        let matched = null;
        for (const r of routes) {
          if (r.method !== method) continue;
          const m = r.re.exec(url.pathname);
          if (m) { matched = r; ctx.params = m.groups || {}; break; }
        }
        if (!matched) throw notFound('Unknown endpoint.');
        if (method !== 'GET') {
          if (req.headers['x-requested-with'] !== 'fetch') throw forbidden('Missing request header.'); // CSRF guard
          if (chunks.length) { try { ctx.body = JSON.parse(Buffer.concat(chunks).toString('utf8')) || {}; } catch { throw bad('Invalid JSON.'); } }
          if (typeof ctx.body !== 'object' || Array.isArray(ctx.body)) throw bad('Invalid JSON.');
        }
        if (matched.opts.auth) {
          ctx.token = auth.parseCookies(req.headers.cookie).sid;
          ctx.user = auth.userForToken(db, ctx.token);
          if (!ctx.user) throw new HttpError(401, 'Please sign in.');
          if (ctx.user.must_change_pw && !matched.opts.allowMustChange) throw new HttpError(403, 'Please change your temporary password first.');
          if (matched.opts.admin && ctx.user.role !== 'admin') throw forbidden('Only the admin can do that.');
        }
        const out = matched.fn(ctx);
        if (method !== 'GET' && hooks.onChange) hooks.onChange();
        const extra = ctx.cookie ? { 'Set-Cookie': ctx.cookie } : {};
        if (ctx.raw) return send(res, 200, ctx.raw.body, { 'Content-Type': ctx.raw.type, 'Content-Disposition': `attachment; filename="${ctx.raw.filename}"`, 'Cache-Control': 'no-store', ...extra });
        sendJson(res, ctx.status, out, extra);
      } catch (e) {
        if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
        console.error('Unexpected error:', e);
        sendJson(res, 500, { error: 'Something went wrong on the server.' });
      }
    });
  };
}

module.exports = { createApp, bootstrapAdmin, HttpError };

if (require.main === module) {
  (async () => {
    const env = process.env;
    const dbFile = env.DB_FILE || path.join(__dirname, 'data', 'expenses.db');
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    let sync = null;
    if (env.GH_BACKUP_REPO || env.GH_BACKUP_TOKEN) {
      if (!env.GH_BACKUP_REPO || !env.GH_BACKUP_TOKEN) throw new Error('Set both GH_BACKUP_REPO and GH_BACKUP_TOKEN, or neither.');
      sync = createSync({ repo: env.GH_BACKUP_REPO, token: env.GH_BACKUP_TOKEN, filePath: env.GH_BACKUP_PATH || 'expenses.db', branch: env.GH_BACKUP_BRANCH || 'main', api: env.GITHUB_API || undefined });
      console.log('GitHub backup: ' + await sync.init(dbFile));
    }
    const db = dbm.open(dbFile);
    if (sync) sync.attach(db);
    const first = bootstrapAdmin(db, env);
    if (first) console.log(`\n=== FIRST START ===\nAdmin: ${String(env.ADMIN_EMAIL).toLowerCase()}\nTemporary password: ${first}\nYou will be asked to change it at first login. This is shown only once.\n===================\n`);
    if (sync) sync.changed();
    const server = http.createServer(createApp(db, env, { onChange: sync ? sync.changed : undefined }));
    const port = Number(env.PORT) || 3000;
    server.listen(port, '0.0.0.0', () => console.log(`Room Expenses running on port ${port}`));
    const stop = async () => {
      setTimeout(() => process.exit(1), 10000).unref();
      server.close();
      if (sync) await sync.flush();
      try { db.close(); } catch { /* ignore */ }
      process.exit(0);
    };
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
  })().catch(e => { console.error('\n' + e.message + '\n'); process.exit(1); });
}
