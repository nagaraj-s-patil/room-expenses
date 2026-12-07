'use strict';
(() => {
  // ------------------------------------------------------------------ helpers
  const $ = (s, r = document) => r.querySelector(s);
  const SVGNS = 'http://www.w3.org/2000/svg';

  /** Tiny DOM builder. Text is always inserted as text nodes, never as HTML, so user data cannot inject markup. */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false || k === 'value') continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'disabled') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    if (props && props.value !== undefined && props.value !== null) el.value = props.value; // after <option>s exist
    return el;
  }

  const ICONS = {
    home: ['M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M9 22V12h6v10'],
    add: ['M12 5v14M5 12h14'],
    list: ['M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01'],
    swap: ['M17 1l4 4-4 4', 'M3 11V9a4 4 0 0 1 4-4h14', 'M7 23l-4-4 4-4', 'M21 13v2a4 4 0 0 1-4 4H3'],
    clock: ['M12 6v6l4 2', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z'],
    admin: ['M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'],
  };
  function icon(name) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name]) { const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); s.append(p); }
    return s;
  }

  const S = { me: null, settings: { groupName: 'Room Expenses', timezone: 'Asia/Kolkata', memberEditLimit: 1 }, users: [], items: [] };
  let navToken = 0;

  async function api(method, path, body) {
    const res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: { 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* not json */ }
    if (res.status === 401 && path !== '/api/login') { S.me = null; renderLogin(); throw new Error('Please sign in again.'); }
    if (!res.ok) throw new Error((data && data.error) || 'Something went wrong.');
    return data;
  }

  // ---------------------------------------------------------------- formatting
  const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = p => '₹' + inr.format(p / 100);
  const absMoney = p => money(Math.abs(p));
  const LABEL = { receive: 'To receive', pay: 'To pay', settled: 'Settled', paid: 'Paid', pending: 'Pending' };
  const pill = k => h('span', { class: 'pill ' + k }, LABEL[k] || k);

  function wall(ms) {
    const f = new Intl.DateTimeFormat('en-GB', { timeZone: S.settings.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const o = {};
    for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
    return o;
  }
  const toLocalInput = ms => { const o = wall(ms); return `${o.year}-${o.month}-${o.day}T${o.hour}:${o.minute}`; };
  function fmtDateTime(ms) {
    if (!ms) return '—';
    const o = wall(ms); let hr = +o.hour; const ap = hr >= 12 ? 'PM' : 'AM'; hr = hr % 12 || 12;
    return `${o.day}-${o.month}-${o.year} ${hr}:${o.minute} ${ap}`;
  }
  const fmtDate = ms => (ms ? fmtDateTime(ms).split(' ')[0] : '—');

  const activeUsers = () => S.users.filter(u => u.active);
  const isAdmin = () => S.me && S.me.role === 'admin';
  const initial = n => (n || '?').trim().charAt(0).toUpperCase();

  // ------------------------------------------------------------------- widgets
  function toast(msg, kind) {
    const t = h('div', { class: 'toast ' + (kind || ''), role: 'status' }, msg);
    $('#toasts').append(t);
    setTimeout(() => t.remove(), 4500);
  }

  function modal(title, body) {
    const dlg = h('dialog', { class: 'modal' },
      h('div', { class: 'modal-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => dlg.close() }, '✕')),
      h('div', { class: 'modal-body' }, body));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }

  function confirmBox(title, message, okLabel, danger) {
    return new Promise(resolve => {
      let answered = false;
      const done = v => { if (!answered) { answered = true; resolve(v); } dlg.close(); };
      const dlg = modal(title, h('div', { class: 'form' }, h('p', { style: 'margin:0' }, message),
        h('div', { class: 'actions' },
          h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => done(true) }, okLabel || 'Confirm'),
          h('button', { class: 'btn', onclick: () => done(false) }, 'Cancel'))));
      dlg.addEventListener('close', () => { if (!answered) { answered = true; resolve(false); } });
    });
  }

  /** Disable a button while an async action runs; show errors as a toast. */
  async function busy(btn, fn) {
    btn.disabled = true;
    try { return await fn(); } catch (e) { toast(e.message, 'bad'); } finally { btn.disabled = false; }
  }

  function showSecret(title, person, password) {
    const dlg = modal(title, h('div', { class: 'form' },
      h('p', { style: 'margin:0' }, `Give these to ${person.name}. The password is shown only once. They must change it when they first sign in.`),
      h('div', {}, h('div', { class: 'muted small' }, 'Website'), h('div', { class: 'secret', style: 'font-size:15px' }, location.origin)),
      h('div', {}, h('div', { class: 'muted small' }, 'Email'), h('div', { class: 'secret', style: 'font-size:15px' }, person.email)),
      h('div', {}, h('div', { class: 'muted small' }, 'Temporary password'), h('div', { class: 'secret' }, password)),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', onclick: async e => {
          const text = `Room Expenses\nWebsite: ${location.origin}\nEmail: ${person.email}\nTemporary password: ${password}`;
          try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied ✓'; } catch { toast('Copy failed. Select the text and copy it.', 'bad'); }
        } }, 'Copy all'),
        h('button', { class: 'btn', onclick: () => dlg.close() }, 'Done'))));
  }

  const field = (label, control, hint) => h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), control, hint ? h('span', { class: 'hint' }, hint) : null);
  const page = (title, sub, ...right) => h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, title), sub ? h('p', {}, sub) : null), right.length ? h('div', { class: 'actions' }, right) : null);
  const empty = (msg, tick) => h('div', { class: 'empty' }, tick ? h('div', { class: 'tick' }, tick) : null, msg);

  // -------------------------------------------------------------------- shell
  const NAV = [['home', 'Home', 'home'], ['add', 'Add', 'add'], ['history', 'History', 'list'], ['settle', 'Settle', 'swap'], ['log', 'Log', 'clock']];

  function renderShell() {
    const nav = h('nav', { class: 'nav', 'aria-label': 'Main' },
      ...NAV.map(([key, label, ic]) => h('a', { href: '#/' + key, 'data-key': key }, icon(ic), h('span', {}, label))),
      isAdmin() ? h('a', { href: '#/admin', 'data-key': 'admin' }, icon('admin'), h('span', {}, 'Admin')) : null);
    $('#app').replaceChildren(
      h('header', { class: 'topbar' },
        h('a', { class: 'brand', href: '#/home' }, h('img', { src: '/icon.svg', alt: '' }), h('span', { id: 'groupname' }, S.settings.groupName)),
        nav,
        h('a', { class: 'userchip', href: '#/account', 'aria-label': 'My account' }, h('span', { class: 'avatar' }, initial(S.me.name)), h('span', { class: 'nm' }, S.me.name))),
      h('main', { id: 'view', tabindex: '-1' }));
  }

  const PAGES = () => ({ home: renderHome, add: renderAdd, history: renderHistory, settle: renderSettle, log: renderLog, admin: renderAdmin, account: renderAccount });

  function route() {
    if (!S.me) return;
    let key = location.hash.replace(/^#\/?/, '') || 'home';
    const pages = PAGES();
    if (!pages[key] || (key === 'admin' && !isAdmin())) key = 'home';
    document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('active', a.dataset.key === key));
    const tok = ++navToken, view = $('#view');
    view.classList.toggle('wide', ['history', 'log', 'settle'].includes(key));
    view.replaceChildren(h('div', { class: 'loading' }, 'Loading…'));
    window.scrollTo(0, 0);
    pages[key]({ mount: el => { if (tok === navToken) view.replaceChildren(el); }, refresh: route })
      .catch(e => { if (tok === navToken) view.replaceChildren(h('div', { class: 'err' }, e.message)); });
  }

  // --------------------------------------------------------------- auth screens
  function authCard(title, sub, ...body) {
    return h('div', { class: 'authwrap' }, h('div', { class: 'card authcard' }, h('img', { class: 'logo', src: '/icon.svg', alt: '' }), h('h1', {}, title), h('p', { class: 'muted', style: 'margin:0 0 16px' }, sub), ...body));
  }

  function renderLogin() {
    const err = h('div', { class: 'err hidden', role: 'alert' });
    const email = h('input', { type: 'email', autocomplete: 'username', required: true, autocapitalize: 'none', inputmode: 'email' });
    const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const btn = h('button', { class: 'btn primary big', type: 'submit' }, 'Sign in');
    const form = h('form', { class: 'form', onsubmit: async e => {
      e.preventDefault(); err.classList.add('hidden');
      await busyLogin();
    } }, field('Email', email), field('Password', pw), err, btn);
    async function busyLogin() {
      btn.disabled = true;
      try { await api('POST', '/api/login', { email: email.value, password: pw.value }); await boot(); }
      catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); }
      finally { btn.disabled = false; }
    }
    $('#app').replaceChildren(authCard('Room Expenses', 'Sign in with the email your admin registered.', form));
    email.focus();
  }

  function renderForcePassword() {
    const err = h('div', { class: 'err hidden', role: 'alert' });
    const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const n1 = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
    const n2 = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
    const btn = h('button', { class: 'btn primary big', type: 'submit' }, 'Save new password');
    const form = h('form', { class: 'form', onsubmit: async e => {
      e.preventDefault(); err.classList.add('hidden');
      if (n1.value !== n2.value) { err.textContent = 'The two new passwords do not match.'; err.classList.remove('hidden'); return; }
      btn.disabled = true;
      try { await api('POST', '/api/change-password', { currentPassword: cur.value, newPassword: n1.value }); await boot(); }
      catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); }
      finally { btn.disabled = false; }
    } }, field('Temporary password', cur), field('New password', n1, 'At least 8 characters.'), field('Repeat new password', n2), err, btn);
    $('#app').replaceChildren(authCard('Choose your password', `Welcome, ${S.me.name}. Replace the temporary password before you continue.`, form));
  }

  // ------------------------------------------------------------------- Home
  function payAction(s) {
    const mine = s.from === S.me.id || s.to === S.me.id;
    if (!(mine || isAdmin())) return pill('pending');
    const label = s.from === S.me.id ? 'I paid' : s.to === S.me.id ? 'I received' : 'Mark as paid';
    return h('button', { class: 'btn small primary', onclick: async e => {
      const ok = await confirmBox('Confirm payment', `${s.fromName} paid ${s.toName} ${money(s.amount)}? Only confirm after the money has actually moved.`, 'Yes, mark as paid');
      if (!ok) return;
      await busy(e.target, async () => {
        await api('POST', '/api/payments', { from: s.from, to: s.to, amount: (s.amount / 100).toFixed(2), status: 'paid', notes: 'Marked from suggestion' });
        toast('Payment recorded. Balances updated.'); route();
      });
    } }, label);
  }

  function payList(suggestions) {
    if (!suggestions.length) return empty('Everyone is settled. Nothing to pay.', '✔');
    return h('div', {}, suggestions.map(s => h('div', { class: 'pay-row' + (s.from === S.me.id || s.to === S.me.id ? ' mine' : '') },
      h('div', { class: 'who' }, h('strong', {}, s.fromName), ' → ', h('strong', {}, s.toName)),
      h('div', { class: 'amt' }, money(s.amount)), payAction(s))));
  }

  function memberCard(b) {
    return h('article', { class: 'card mcard ' + b.status },
      h('header', {}, h('h3', {}, b.name + (b.id === S.me.id ? ' (you)' : '')), pill(b.status)),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Total paid'), h('span', { class: 'v' }, money(b.paid))),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Personal share'), h('span', { class: 'v' }, money(b.share))),
      h('div', { class: 'kv rec' }, h('span', { class: 'k' }, 'Amount to receive'), h('span', { class: 'v' }, money(Math.max(b.balance, 0)))),
      h('div', { class: 'kv owe' }, h('span', { class: 'k' }, 'Amount to pay'), h('span', { class: 'v' }, money(Math.max(-b.balance, 0)))),
      h('div', { class: 'kv bal ' + b.status }, h('span', { class: 'k' }, 'Current balance'), h('span', { class: 'v' }, (b.balance > 0 ? '+' : b.balance < 0 ? '−' : '') + absMoney(b.balance))));
  }

  async function renderHome(ctx) {
    const [sum, exps] = await Promise.all([api('GET', '/api/summary'), api('GET', '/api/expenses')]);
    const me = sum.balances.find(b => b.id === S.me.id) || { balance: 0, status: 'settled' };
    const sub = { receive: 'You will receive this amount.', pay: 'You need to pay this amount.', settled: 'You are all settled up.' }[me.status];
    const total = sum.total || 1;
    const el = h('div', {},
      page(`Hi, ${S.me.name}`, S.settings.groupName),
      h('section', { class: 'hero ' + me.status },
        h('div', {}, h('div', { class: 'lab' }, 'Your balance'), h('div', { class: 'amt' }, absMoney(me.balance)), h('div', { class: 'sub' }, sub)),
        h('div', {}, pill(me.status), h('div', { style: 'margin-top:10px' }, h('a', { class: 'btn primary', href: '#/add' }, '+ Add expense')))),
      h('div', { class: 'grid kpis', style: 'margin-top:16px' },
        [['Total spent', money(sum.total)], ['This month', money(sum.month)], ['Still to settle', money(sum.owedTotal)], ['Entries', String(sum.count)]]
          .map(([k, v]) => h('div', { class: 'card kpi' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v)))),
      h('div', { class: 'section-title' }, h('h2', {}, 'Who pays whom'), h('a', { href: '#/settle' }, 'Settlement sheet')),
      h('div', { class: 'card' }, payList(sum.suggestions)),
      h('div', { class: 'section-title' }, h('h2', {}, 'Everyone’s balance')),
      h('div', { class: 'grid members' }, sum.balances.map(memberCard)),
      h('div', { class: 'section-title' }, h('h2', {}, 'Spending by item')),
      h('div', { class: 'card bars' }, sum.byItem.length ? sum.byItem.map(i => {
        const fill = h('div', { class: 'fill' }); fill.style.width = Math.max(2, Math.round(i.amount * 100 / total)) + '%';
        return h('div', { class: 'bar' }, h('div', { class: 'top' }, h('strong', {}, i.name), h('span', {}, `${money(i.amount)} · ${Math.round(i.amount * 100 / total)}%`)), h('div', { class: 'track' }, fill));
      }) : empty('No expenses yet. Add the first one.')),
      h('div', { class: 'section-title' }, h('h2', {}, 'Recent expenses'), h('a', { href: '#/history' }, 'See all')),
      h('div', { class: 'card' }, exps.length ? h('ul', { class: 'recent' }, exps.slice(0, 5).map(e => h('li', {},
        h('div', {}, h('strong', {}, e.item), h('div', { class: 'muted small' }, `${e.paidByName} paid · ${fmtDateTime(e.occurredAt)}`)),
        h('strong', {}, money(e.amount))))) : empty('Nothing here yet.')));
    ctx.mount(el);
  }

  // ----------------------------------------------------------- expense form
  function expenseForm({ existing, onSaved, onCancel }) {
    const nowLocal = () => toLocalInput(Date.now());
    const payers = S.users.filter(u => u.active || (existing && existing.paidBy === u.id));
    const sharers = S.users.filter(u => u.active || (existing && existing.sharedWith.includes(u.id)));
    const items = S.items.filter(i => i.active || (existing && existing.itemId === i.id));
    let touchedTime = !!existing;

    const when = h('input', { type: 'datetime-local', required: true, value: existing ? toLocalInput(existing.occurredAt) : nowLocal(), max: nowLocal(), oninput: () => { touchedTime = true; } });
    const item = h('select', { required: true, value: existing ? String(existing.itemId) : '' },
      h('option', { value: '' }, 'Choose item…'), items.map(i => h('option', { value: String(i.id) }, i.name)));
    const amount = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00', required: true, value: existing ? (existing.amount / 100).toFixed(2) : '', oninput: updateEach });
    const paidBy = h('select', { required: true, value: String(existing ? existing.paidBy : S.me.id) }, payers.map(u => h('option', { value: String(u.id) }, u.name + (u.id === S.me.id ? ' (you)' : ''))));
    const notes = h('input', { type: 'text', maxlength: 200, placeholder: 'Optional', value: existing ? existing.notes : '' });
    const each = h('div', { class: 'hint muted small', 'aria-live': 'polite' });
    const err = h('div', { class: 'err hidden', role: 'alert' });
    const boxes = sharers.map(u => ({ u, box: h('input', { type: 'checkbox', checked: existing ? existing.sharedWith.includes(u.id) : u.active, onchange: updateEach }) }));

    function selected() { return boxes.filter(b => b.box.checked).map(b => b.u.id); }
    function updateEach() {
      const a = Number(String(amount.value).replace(/,/g, '')), n = selected().length;
      each.textContent = a > 0 && n ? `About ${money(Math.round(a * 100 / n))} each, split between ${n} ${n === 1 ? 'person' : 'people'}.` : '';
    }
    updateEach();

    const save = h('button', { class: 'btn primary big', type: 'submit' }, existing ? 'Save changes' : 'Save expense');
    const form = h('form', { class: 'form', novalidate: true, onsubmit: async e => {
      e.preventDefault(); err.classList.add('hidden');
      const fail = m => { err.textContent = m; err.classList.remove('hidden'); err.scrollIntoView({ block: 'nearest' }); };
      if (!item.value) return fail('Choose an item.');
      if (!/^\d{1,7}(\.\d{1,2})?$/.test(String(amount.value).trim().replace(/,/g, '')) || Number(amount.value.replace(/,/g, '')) <= 0) return fail('Enter an amount greater than 0, like 60 or 60.50.');
      if (!selected().length) return fail('Pick at least one person to share with.');
      if (!when.value) return fail('Pick a date and time.');
      const body = { itemId: Number(item.value), amount: amount.value.replace(/,/g, ''), paidBy: Number(paidBy.value), sharedWith: selected(), notes: notes.value };
      if (existing || touchedTime) body.occurredAt = when.value; // untouched = server stamps the exact current time
      save.disabled = true;
      try {
        const res = existing ? await api('PUT', `/api/expenses/${existing.id}`, body) : await api('POST', '/api/expenses', body);
        onSaved(res);
      } catch (ex) { fail(ex.message); } finally { save.disabled = false; }
    } },
      h('div', { class: 'auto' }, `👤 Entered by ${existing ? existing.enteredByName : S.me.name}${existing ? '' : ' (detected from your login)'}`),
      field('Item', item),
      field('Amount', h('div', { class: 'amount-wrap' }, h('span', {}, '₹'), amount), null),
      each,
      h('div', { class: 'row2' }, field('Paid by', paidBy, existing ? null : 'Defaults to you.'),
        field('Date & time', when, existing ? null : 'Current time is filled in. Change it if the purchase was earlier.')),
      h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Shared between'),
        h('div', { class: 'chips' }, boxes.map(b => h('label', { class: 'chip' }, b.box, h('span', {}, b.u.name))),
          h('button', { class: 'btn small ghost', type: 'button', onclick: () => { const all = boxes.every(b => b.box.checked); boxes.forEach(b => { b.box.checked = !all; }); updateEach(); } }, 'All / none')),
        h('span', { class: 'hint' }, 'Everyone by default. Untick people who did not use this item.')),
      field('Notes', notes), err,
      h('div', { class: 'actions' }, save, onCancel ? h('button', { class: 'btn big', type: 'button', onclick: onCancel }, 'Cancel') : null));
    return form;
  }

  async function renderAdd(ctx) {
    if (!S.items.some(i => i.active)) return ctx.mount(h('div', {}, page('Add expense'), h('div', { class: 'info' }, isAdmin() ? 'No items yet. Add items in Admin first.' : 'No items yet. Ask the admin to add items.')));
    const holder = h('div', { class: 'card' });
    const render = () => holder.replaceChildren(expenseForm({
      onSaved: e => { toast(`Saved ${e.ref}: ${e.item} ${money(e.amount)}`); render(); lastBox.replaceChildren(h('div', { class: 'info', style: 'background:var(--green-bg);color:var(--green)' }, `✔ ${e.ref} saved at ${fmtDateTime(e.createdAt)}. `, h('a', { href: '#/history' }, 'View in history'))); },
    }));
    const lastBox = h('div', { style: 'margin-bottom:12px' });
    render();
    ctx.mount(h('div', {}, page('Add expense', 'Date, time, who paid and who entered it are filled in for you.'), lastBox, holder));
  }

  // ---------------------------------------------------------------- History
  async function renderHistory(ctx) {
    const all = await api('GET', '/api/expenses');
    const F = { from: '', to: '', paidBy: '', item: '' };
    const body = h('div', {});
    const mk = (k, el) => { el.addEventListener('input', () => { F[k] = el.value; draw(); }); return el; };
    const filters = h('div', { class: 'card filters' },
      field('From', mk('from', h('input', { type: 'date' }))), field('To', mk('to', h('input', { type: 'date' }))),
      field('Paid by', mk('paidBy', h('select', {}, h('option', { value: '' }, 'Everyone'), S.users.map(u => h('option', { value: String(u.id) }, u.name))))),
      field('Item', mk('item', h('select', {}, h('option', { value: '' }, 'All items'), [...new Set(all.map(e => e.item))].sort().map(n => h('option', { value: n }, n))))),
      h('button', { class: 'btn', onclick: () => { ctx.refresh(); } }, 'Reset'));

    function draw() {
      const rows = all.filter(e => {
        const d = toLocalInput(e.occurredAt).slice(0, 10);
        return (!F.from || d >= F.from) && (!F.to || d <= F.to) && (!F.paidBy || String(e.paidBy) === F.paidBy) && (!F.item || e.item === F.item);
      });
      const total = rows.reduce((a, e) => a + e.amount, 0), nAct = activeUsers().length;
      const sharedText = e => (e.sharedWith.length === nAct && activeUsers().every(u => e.sharedWith.includes(u.id)) ? 'Everyone' : e.sharedWithNames.join(', '));
      const td = (label, ...c) => h('td', { 'data-label': label }, c);
      body.replaceChildren(
        rows.length ? h('table', { class: 'tbl' },
          h('thead', {}, h('tr', {}, ['ID', 'Date & time', 'Item', 'Amount', 'Paid by', 'Shared between', 'Notes', 'Entered by', 'Last updated', ''].map((t, i) => h('th', { class: i === 3 ? 'num' : '' }, t)))),
          h('tbody', {}, rows.map(e => h('tr', {},
            h('td', { class: 'nw', 'data-label': 'ID' }, e.ref), h('td', { class: 'nw', 'data-label': 'When' }, fmtDateTime(e.occurredAt)), td('Item', h('strong', {}, e.item)),
            h('td', { class: 'num', 'data-label': 'Amount' }, h('strong', {}, money(e.amount))),
            td('Paid by', e.paidByName), td('Shared', sharedText(e)), td('Notes', e.notes || '—'), td('Entered by', e.enteredByName),
            h('td', { class: 'nw', 'data-label': 'Updated' }, fmtDateTime(e.updatedAt), e.updatedByName !== e.enteredByName || e.updatedAt - e.createdAt > 60000 ? h('div', { class: 'sub' }, 'by ' + e.updatedByName) : null),
            h('td', { class: 'actions' }, rowActions(e)))))) : empty('No expenses match these filters.'),
        h('div', { class: 'totalbar' }, h('span', {}, `${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}`), h('strong', { style: 'color:var(--ink)' }, `Total ${money(total)}`)));
    }

    function rowActions(e) {
      const out = [];
      if (e.canEdit) out.push(h('button', { class: 'btn small', onclick: () => openEdit(e) }, 'Edit' + (e.editsLeft !== null ? ` (${e.editsLeft} left)` : '')));
      else if (e.enteredBy === S.me.id) out.push(h('span', { class: 'muted small' }, 'Edit used'));
      if (isAdmin() && e.memberEdits > 0) out.push(h('button', { class: 'btn small ghost', title: 'Give the member one more edit', onclick: async ev => {
        await busy(ev.target, async () => { await api('POST', `/api/expenses/${e.id}/unlock`); toast(`${e.ref} unlocked for another edit.`); ctx.refresh(); });
      } }, 'Unlock'));
      if (isAdmin()) out.push(h('button', { class: 'btn small danger', onclick: async ev => {
        if (!(await confirmBox('Delete expense?', `${e.ref}: ${e.item} ${money(e.amount)} paid by ${e.paidByName}. Balances will be recalculated. This is recorded in the log.`, 'Delete', true))) return;
        await busy(ev.target, async () => { await api('DELETE', `/api/expenses/${e.id}`); toast(`${e.ref} deleted.`); ctx.refresh(); });
      } }, 'Delete'));
      return out;
    }

    function openEdit(e) {
      const note = isAdmin() ? null : h('div', { class: 'info', style: 'margin-bottom:12px' }, 'You can edit this expense only once. Check everything before saving. After that only the admin can change it.');
      const dlg = modal(`Edit ${e.ref}`, h('div', {}, note, expenseForm({ existing: e, onCancel: () => dlg.close(), onSaved: () => { dlg.close(); toast(`${e.ref} updated.`); ctx.refresh(); } })));
    }

    draw();
    ctx.mount(h('div', {}, page('Expense history', 'Every expense, newest first.', h('a', { class: 'btn', href: '/api/export/expenses.csv', download: 'expenses.csv' }, '⬇ Export CSV')), filters, h('div', { class: 'tablewrap' }, body)));
  }

  // ----------------------------------------------------------------- Settle
  async function renderSettle(ctx) {
    const [sum, pays] = await Promise.all([api('GET', '/api/summary'), api('GET', '/api/payments')]);
    const users = S.users.filter(u => u.active);
    const from = h('select', { required: true, value: String(S.me.id) }, users.map(u => h('option', { value: String(u.id) }, u.name)));
    const to = h('select', { required: true, value: '' }, h('option', { value: '' }, 'Choose…'), users.map(u => h('option', { value: String(u.id) }, u.name)));
    const amt = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0.00', required: true });
    const status = h('select', {}, h('option', { value: 'paid' }, 'Paid'), h('option', { value: 'pending' }, 'Pending'));
    const when = h('input', { type: 'datetime-local', value: toLocalInput(Date.now()), max: toLocalInput(Date.now()) });
    const note = h('input', { type: 'text', maxlength: 200, placeholder: 'e.g. UPI, cash' });
    const err = h('div', { class: 'err hidden', role: 'alert' });
    const form = h('form', { class: 'form', onsubmit: async e => {
      e.preventDefault(); err.classList.add('hidden');
      const btn = e.submitter || form.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        await api('POST', '/api/payments', { from: Number(from.value), to: Number(to.value), amount: amt.value.replace(/,/g, ''), status: status.value, paidAt: status.value === 'paid' ? when.value : undefined, notes: note.value });
        toast('Payment recorded.'); ctx.refresh();
      } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); } finally { btn.disabled = false; }
    } },
      h('div', { class: 'row2' }, field('From (pays)', from), field('To (receives)', to)),
      h('div', { class: 'row2' }, field('Amount (₹)', amt), field('Status', status)),
      h('div', { class: 'row2' }, field('Settlement date & time', when), field('Payment notes', note)), err,
      h('button', { class: 'btn primary', type: 'submit' }, 'Record payment'));

    const acts = p => {
      const out = [];
      if (p.status === 'pending' && p.canEdit) out.push(h('button', { class: 'btn small primary', onclick: async ev => {
        if (!(await confirmBox('Mark as paid?', `${p.fromName} → ${p.toName} ${money(p.amount)}. Balances will update.`, 'Yes, paid'))) return;
        await busy(ev.target, async () => { await api('PUT', `/api/payments/${p.id}`, { status: 'paid' }); toast('Marked as paid.'); ctx.refresh(); });
      } }, 'Mark paid'));
      if (p.status === 'paid' && p.canRevert) out.push(h('button', { class: 'btn small ghost', onclick: async ev => {
        await busy(ev.target, async () => { await api('PUT', `/api/payments/${p.id}`, { status: 'pending' }); toast('Set back to pending.'); ctx.refresh(); });
      } }, 'Undo'));
      if (isAdmin()) out.push(h('button', { class: 'btn small danger', onclick: async ev => {
        if (!(await confirmBox('Delete payment?', `${p.fromName} → ${p.toName} ${money(p.amount)}. Balances will change.`, 'Delete', true))) return;
        await busy(ev.target, async () => { await api('DELETE', `/api/payments/${p.id}`); toast('Payment deleted.'); ctx.refresh(); });
      } }, 'Delete'));
      return out;
    };
    const td = (l, ...c) => h('td', { 'data-label': l }, c);
    ctx.mount(h('div', {},
      page('Who pays whom', 'Updates automatically after every expense and payment.'),
      h('div', { class: 'card' }, payList(sum.suggestions)),
      h('div', { class: 'section-title' }, h('h2', {}, 'Payment record')),
      pays.length ? h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, ['ID', 'Payment', 'Amount', 'Status', 'Settlement date', 'Notes', ''].map((t, i) => h('th', { class: i === 2 ? 'num' : '' }, t)))),
        h('tbody', {}, pays.map(p => h('tr', {}, td('ID', 'PAY-' + String(p.id).padStart(3, '0')), td('Payment', h('strong', {}, p.fromName), ' → ', h('strong', {}, p.toName)),
          h('td', { class: 'num', 'data-label': 'Amount' }, h('strong', {}, money(p.amount))), td('Status', pill(p.status)),
          td('Date', p.status === 'paid' ? fmtDateTime(p.paidAt) : '—'), td('Notes', p.notes || '—'), h('td', { class: 'actions' }, acts(p)))))) : h('div', { class: 'card' }, empty('No payments recorded yet.')),
      h('details', { class: 'card section' }, h('summary', { style: 'cursor:pointer;font-weight:700' }, '+ Record a payment manually'), h('div', { style: 'margin-top:14px' }, form))));
  }

  // -------------------------------------------------------------------- Log
  async function renderLog(ctx) {
    let rows = await api('GET', '/api/audit?limit=100');
    let more = rows.length === 100;
    const list = h('div', {}), q = h('input', { type: 'text', placeholder: 'Search by person, EXP-0001, item, field…', oninput: draw });
    const moreBtn = h('button', { class: 'btn', onclick: async e => {
      await busy(e.target, async () => { const next = await api('GET', `/api/audit?limit=100&before=${rows[rows.length - 1].id}`); rows = rows.concat(next); more = next.length === 100; draw(); });
    } }, 'Load older entries');
    function draw() {
      const s = q.value.trim().toLowerCase();
      const shown = rows.filter(r => !s || [r.actor, r.ref, r.action, r.field, r.oldValue, r.newValue, r.entity].join(' ').toLowerCase().includes(s));
      const td = (l, ...c) => h('td', { 'data-label': l }, c);
      list.replaceChildren(...[shown.length ? h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, ['When', 'Who', 'What', 'Field', 'Previous value', 'New value'].map(t => h('th', {}, t)))),
        h('tbody', {}, shown.map(r => h('tr', {}, h('td', { class: 'nw', 'data-label': 'When' }, fmtDateTime(r.ts)), td('Who', r.actor), td('What', h('strong', {}, r.ref || r.entity), ' ', r.action),
          td('Field', r.field || '—'), td('Previous', r.oldValue ? h('span', { class: r.field ? 'diff-old' : '' }, r.oldValue) : '—'), td('New', r.newValue ? h('span', { class: r.field ? 'diff-new' : '' }, r.newValue) : '—'))))) : empty('Nothing matches.'),
      more && !s ? h('div', { style: 'text-align:center;margin-top:12px' }, moreBtn) : null].filter(Boolean));
    }
    draw();
    ctx.mount(h('div', {}, page('Audit log', 'Who created or changed what, with the previous and new value. Entries cannot be edited or deleted.'), h('div', { class: 'card' }, field('Search', q)), h('div', { class: 'tablewrap' }, list)));
  }

  // ------------------------------------------------------------------ Admin
  async function reloadBoot() {
    const b = await api('GET', '/api/bootstrap');
    Object.assign(S, { me: b.me, settings: b.settings, users: b.users, items: b.items });
    const g = $('#groupname'); if (g) g.textContent = S.settings.groupName;
  }

  async function renderAdmin(ctx) {
    await reloadBoot();
    const people = S.users.map(u => {
      const name = h('input', { type: 'text', maxlength: 40, value: u.name }), email = h('input', { type: 'email', value: u.email });
      const role = h('select', { value: u.role }, h('option', { value: 'member' }, 'Member'), h('option', { value: 'admin' }, 'Admin'));
      const active = h('input', { type: 'checkbox', checked: u.active });
      return h('div', { class: 'person' + (u.active ? '' : ' off') },
        field('Name', name), field('Email (login)', email), field('Role', role),
        h('label', { class: 'switch' }, active, 'Active'),
        h('div', { class: 'actions' },
          h('button', { class: 'btn small primary', onclick: async e => { await busy(e.target, async () => {
            await api('PUT', `/api/admin/users/${u.id}`, { name: name.value, email: email.value, role: role.value, active: active.checked });
            toast(`${name.value} saved.`); ctx.refresh();
          }); } }, 'Save'),
          h('button', { class: 'btn small', onclick: async e => {
            if (!(await confirmBox('Reset password?', `${u.name} will be signed out and must use a new temporary password.`, 'Reset'))) return;
            await busy(e.target, async () => { const r = await api('PUT', `/api/admin/users/${u.id}`, { resetPassword: true }); showSecret('New temporary password', r.user, r.tempPassword); });
          } }, 'Reset password')));
    });

    const nn = h('input', { type: 'text', maxlength: 40, required: true, placeholder: 'e.g. Vijay' }), ne = h('input', { type: 'email', required: true, placeholder: 'their Google / any email', autocapitalize: 'none' });
    const nr = h('select', {}, h('option', { value: 'member' }, 'Member'), h('option', { value: 'admin' }, 'Admin'));
    const addPerson = h('form', { class: 'card form', onsubmit: async e => {
      e.preventDefault(); const btn = e.submitter; btn.disabled = true;
      try { const r = await api('POST', '/api/admin/users', { name: nn.value, email: ne.value, role: nr.value }); showSecret('Person added', r.user, r.tempPassword); ctx.refresh(); }
      catch (ex) { toast(ex.message, 'bad'); } finally { btn.disabled = false; }
    } }, h('h3', {}, 'Add a person'), h('div', { class: 'row2' }, field('Name', nn), field('Email', ne)), field('Role', nr), h('button', { class: 'btn primary', type: 'submit' }, 'Add person'));

    const items = S.items.map(i => {
      const name = h('input', { type: 'text', maxlength: 40, value: i.name, 'aria-label': 'Item name' });
      return h('div', { class: 'itemrow' }, name,
        h('button', { class: 'btn small', onclick: async e => { await busy(e.target, async () => { await api('PUT', `/api/admin/items/${i.id}`, { name: name.value }); toast('Item renamed.'); ctx.refresh(); }); } }, 'Rename'),
        h('button', { class: 'btn small ' + (i.active ? 'ghost' : 'primary'), onclick: async e => { await busy(e.target, async () => { await api('PUT', `/api/admin/items/${i.id}`, { active: !i.active }); toast(i.active ? 'Item hidden from new expenses.' : 'Item visible again.'); ctx.refresh(); }); } }, i.active ? 'Hide' : 'Show'),
        i.active ? null : pill('pending'));
    });
    const ni = h('input', { type: 'text', maxlength: 40, required: true, placeholder: 'e.g. Milk, Rice, Gas cylinder' });
    const addItem = h('form', { class: 'itemrow', style: 'margin-top:14px', onsubmit: async e => {
      e.preventDefault(); const btn = e.submitter; btn.disabled = true;
      try { await api('POST', '/api/admin/items', { name: ni.value }); toast('Item added.'); ctx.refresh(); } catch (ex) { toast(ex.message, 'bad'); } finally { btn.disabled = false; }
    } }, ni, h('button', { class: 'btn primary', type: 'submit' }, 'Add item'));

    const gn = h('input', { type: 'text', maxlength: 40, value: S.settings.groupName });
    const lim = h('input', { type: 'number', min: 0, max: 10, step: 1, value: String(S.settings.memberEditLimit) });
    const tz = h('input', { type: 'text', value: S.settings.timezone, list: 'tzlist' });
    const settings = h('form', { class: 'card form', onsubmit: async e => {
      e.preventDefault(); const btn = e.submitter; btn.disabled = true;
      try { await api('PUT', '/api/admin/settings', { groupName: gn.value, memberEditLimit: Number(lim.value), timezone: tz.value }); toast('Settings saved.'); await reloadBoot(); ctx.refresh(); }
      catch (ex) { toast(ex.message, 'bad'); } finally { btn.disabled = false; }
    } }, h('div', { class: 'row2' }, field('Group name', gn), field('Time zone', tz, 'Default Asia/Kolkata (India).')),
      field('Edits each member gets per expense', lim, 'Members can edit their own expense this many times. You can always edit anything and can unlock a locked entry in History.'),
      h('datalist', { id: 'tzlist' }, ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'UTC'].map(z => h('option', { value: z }))),
      h('button', { class: 'btn primary', type: 'submit' }, 'Save settings'));

    ctx.mount(h('div', {}, page('Admin', 'Only admins see this page.'),
      h('div', { class: 'section-title' }, h('h2', {}, 'People')), h('div', { class: 'people' }, people), h('div', { style: 'margin-top:12px' }, addPerson),
      h('div', { class: 'section-title' }, h('h2', {}, 'Expense items')), h('div', { class: 'card' }, items, addItem),
      h('div', { class: 'section-title' }, h('h2', {}, 'Settings')), settings,
      h('div', { class: 'section-title' }, h('h2', {}, 'Backup')),
      h('div', { class: 'card' }, h('p', { style: 'margin-top:0' }, 'Download a full copy of all data. Do this every week and keep the file somewhere safe (for example Google Drive). It contains everyone’s hashed passwords, so do not share it.'),
        h('a', { class: 'btn primary', href: '/api/admin/backup', download: '' }, '⬇ Download backup'))));
  }

  // ---------------------------------------------------------------- Account
  async function renderAccount(ctx) {
    const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const n1 = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
    const n2 = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
    const form = h('form', { class: 'card form', onsubmit: async e => {
      e.preventDefault();
      if (n1.value !== n2.value) return toast('The two new passwords do not match.', 'bad');
      const btn = e.submitter; btn.disabled = true;
      try { await api('POST', '/api/change-password', { currentPassword: cur.value, newPassword: n1.value }); toast('Password changed.'); form.reset(); }
      catch (ex) { toast(ex.message, 'bad'); } finally { btn.disabled = false; }
    } }, h('h3', {}, 'Change password'), field('Current password', cur), field('New password', n1, 'At least 8 characters.'), field('Repeat new password', n2), h('button', { class: 'btn primary', type: 'submit' }, 'Change password'));
    ctx.mount(h('div', {}, page('My account'),
      h('div', { class: 'card' }, h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Name'), h('strong', {}, S.me.name)), h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Email'), h('strong', {}, S.me.email)), h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Role'), h('strong', {}, isAdmin() ? 'Admin' : 'Member'))),
      h('div', { style: 'margin-top:16px' }, form),
      h('div', { style: 'margin-top:16px' }, h('button', { class: 'btn', onclick: async () => { try { await api('POST', '/api/logout'); } catch { /* ignore */ } S.me = null; location.hash = ''; renderLogin(); } }, 'Sign out'))));
  }

  // ------------------------------------------------------------------- boot
  async function boot() {
    try { await reloadBoot(); } catch { return renderLogin(); }
    if (S.me.mustChangePw) return renderForcePassword();
    renderShell();
    route();
  }

  window.addEventListener('hashchange', route);
  boot();
})();
