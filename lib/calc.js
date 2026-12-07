'use strict';
// All money is handled in paise (integers) so nothing ever drifts by a fraction of a rupee.

/** Split a total equally. Leftover paise are handed out one by one; the starting person rotates with `seed` (expense id). */
function splitEqual(totalPaise, userIds, seed = 0) {
  const ids = [...new Set(userIds)].sort((a, b) => a - b);
  const n = ids.length;
  const out = {};
  if (!n) return out;
  const base = Math.floor(totalPaise / n);
  const rem = totalPaise - base * n;
  const offset = ((seed % n) + n) % n;
  ids.forEach((id, i) => {
    const pos = (i - offset + n) % n;
    out[id] = base + (pos < rem ? 1 : 0);
  });
  return out;
}

/**
 * users:    [{id,name,active}]
 * expenses: [{id,amount,paidBy,sharedWith:[ids]}]  (amount in paise)
 * payments: [{from,to,amount,status}]             (only status 'paid' counts)
 */
function computeBalances(users, expenses, payments) {
  const m = new Map(users.map(u => [u.id, { id: u.id, name: u.name, active: !!u.active, paid: 0, share: 0, paidOut: 0, received: 0 }]));
  for (const e of expenses) {
    const p = m.get(e.paidBy);
    if (p) p.paid += e.amount;
    const sh = splitEqual(e.amount, e.sharedWith, e.id);
    for (const [id, v] of Object.entries(sh)) {
      const r = m.get(Number(id));
      if (r) r.share += v;
    }
  }
  for (const p of payments) {
    if (p.status !== 'paid') continue;
    const a = m.get(p.from), b = m.get(p.to);
    if (a) a.paidOut += p.amount;
    if (b) b.received += p.amount;
  }
  return [...m.values()].map(r => {
    const net = r.paid - r.share;
    const balance = net + r.paidOut - r.received;
    return { ...r, net, balance, status: balance > 0 ? 'receive' : balance < 0 ? 'pay' : 'settled' };
  });
}

/** Fewest-payments settlement: biggest debtor pays biggest creditor, repeat. At most (people - 1) payments. */
function suggestSettlements(balances) {
  const byBig = (a, b) => b.amt - a.amt || a.id - b.id;
  const cr = balances.filter(b => b.balance > 0).map(b => ({ id: b.id, amt: b.balance })).sort(byBig);
  const db = balances.filter(b => b.balance < 0).map(b => ({ id: b.id, amt: -b.balance })).sort(byBig);
  const out = [];
  let i = 0, j = 0;
  while (i < db.length && j < cr.length) {
    const t = Math.min(db[i].amt, cr[j].amt);
    out.push({ from: db[i].id, to: cr[j].id, amount: t });
    db[i].amt -= t; cr[j].amt -= t;
    if (db[i].amt === 0) i++;
    if (cr[j].amt === 0) j++;
  }
  return out;
}

/** "60", "60.5", 60.25 -> paise. Returns null when invalid. */
function parseAmount(v) {
  const s = String(v ?? '').trim().replace(/,/g, '');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const p = Math.round(parseFloat(s) * 100);
  return p > 0 ? p : null;
}

const moneyFmt = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtMoney = p => '₹' + moneyFmt.format(p / 100);

function parts(ms, tz) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true });
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  return o;
}
const fmtDateTime = (ms, tz) => { const o = parts(ms, tz); return `${o.day}-${o.month}-${o.year} ${o.hour}:${o.minute} ${String(o.dayPeriod).toUpperCase()}`; };
const fmtDate = (ms, tz) => { const o = parts(ms, tz); return `${o.day}-${o.month}-${o.year}`; };
const monthKey = (ms, tz) => { const o = parts(ms, tz); return `${o.year}-${o.month}`; };

module.exports = { splitEqual, computeBalances, suggestSettlements, parseAmount, fmtMoney, fmtDateTime, fmtDate, monthKey };
