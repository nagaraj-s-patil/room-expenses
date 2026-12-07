'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const dbm = require('../lib/db');
const { createSync } = require('../lib/gh-sync');
const { bootstrapAdmin } = require('../server');

/** Minimal fake of the GitHub REST endpoints we use (repo info + contents GET/PUT with sha checking). */
function fakeGitHub(opts = {}) {
  const st = { file: null, puts: 0, repo: { private: true, permissions: { push: true } }, failGet: 0, failRepo: 0, ...opts };
  const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');
  st.server = http.createServer((req, res) => {
    const chunks = []; req.on('data', d => chunks.push(d));
    req.on('end', () => {
      const send = (code, obj, raw) => { res.writeHead(code, { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }); res.end(raw || JSON.stringify(obj)); };
      if (req.headers.authorization !== 'Bearer good-token') return send(401, { message: 'Bad credentials' });
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/repos/me/data') { if (st.failRepo) return send(st.failRepo, {}); return send(200, st.repo); }
      if (u.pathname !== '/repos/me/data/contents/expenses.db') return send(404, {});
      if (req.method === 'GET') {
        if (st.failGet) return send(st.failGet, {});
        if (!st.file) return send(404, {});
        if (/raw/.test(req.headers.accept)) return send(200, null, st.file);
        return send(200, { sha: sha1(st.file) });
      }
      if (req.method === 'PUT') {
        const b = JSON.parse(Buffer.concat(chunks).toString());
        if (st.file && b.sha !== sha1(st.file)) return send(b.sha ? 409 : 422, { message: 'sha mismatch' });
        if (!st.file && b.sha) return send(422, {});
        st.file = Buffer.from(b.content, 'base64'); st.puts++;
        return send(200, { content: { sha: sha1(st.file) } });
      }
      send(405, {});
    });
  });
  return new Promise(r => st.server.listen(0, '127.0.0.1', () => { st.api = 'http://127.0.0.1:' + st.server.address().port; r(st); }));
}

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rx-')), 'expenses.db');
const mk = (gh, extra = {}) => createSync({ repo: 'me/data', token: 'good-token', api: gh.api, debounceMs: 20, retryMs: 50, log: { error() {} }, ...extra });
const quiet = { error() {} };

test('first run: nothing in GitHub yet, starts fresh and uploads a valid database', async () => {
  const gh = await fakeGitHub(); const f = tmpFile(); const sync = mk(gh);
  assert.match(await sync.init(f), /no backup yet/);
  const db = dbm.open(f); sync.attach(db); bootstrapAdmin(db, { ADMIN_EMAIL: 'a@example.com', ADMIN_PASSWORD: 'long-enough-1' });
  sync.changed(); await sync.flush();
  assert.equal(gh.puts, 1); assert.equal(gh.file.subarray(0, 15).toString(), 'SQLite format 3');
  db.close(); gh.server.close();
});

test('round trip: data survives losing the local disk (fresh container restores from GitHub)', async () => {
  const gh = await fakeGitHub(); const f1 = tmpFile(); const s1 = mk(gh);
  await s1.init(f1); const db1 = dbm.open(f1); s1.attach(db1);
  bootstrapAdmin(db1, { ADMIN_EMAIL: 'a@example.com', ADMIN_NAME: 'Nagaraj', ADMIN_PASSWORD: 'long-enough-1' });
  db1.prepare("INSERT INTO settings(key,value) VALUES('marker','kept') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  await s1.flush(); db1.close();

  const f2 = tmpFile(); const s2 = mk(gh);                       // brand-new empty container
  assert.match(await s2.init(f2), /restored/);
  const db2 = dbm.open(f2);
  assert.equal(db2.prepare("SELECT value FROM settings WHERE key='marker'").get().value, 'kept');
  assert.equal(db2.prepare('SELECT name FROM users').get().name, 'Nagaraj');
  assert.equal(bootstrapAdmin(db2, { ADMIN_EMAIL: 'other@example.com' }), null, 'does not create a second admin after restore');
  db2.close(); gh.server.close();
});

test('SAFETY: GitHub errors or bad token stop the app instead of starting empty', async () => {
  const gh = await fakeGitHub({ file: Buffer.alloc(2048) });
  await assert.rejects(createSync({ repo: 'me/data', token: 'wrong', api: gh.api }).init(tmpFile()), /rejected/);
  gh.failGet = 500; await assert.rejects(mk(gh).init(tmpFile()), /500/);
  gh.failGet = 0; await assert.rejects(mk(gh).init(tmpFile()), /not a valid database/);   // file is zeros, not SQLite
  gh.failRepo = 404; await assert.rejects(mk(gh).init(tmpFile()), /not found/);
  gh.failRepo = 0; gh.repo = { private: false }; await assert.rejects(mk(gh).init(tmpFile()), /PUBLIC/);
  gh.repo = { private: true, permissions: { push: false } }; await assert.rejects(mk(gh).init(tmpFile()), /read-only/);
  gh.server.close();
});

test('does not restore over an existing local database', async () => {
  const gh = await fakeGitHub({ file: Buffer.alloc(2048) }); const f = tmpFile();
  dbm.open(f).close();
  assert.match(await mk(gh).init(f), /local database found/);
  gh.server.close();
});

test('many quick changes are batched into few uploads; stale sha is recovered', async () => {
  const gh = await fakeGitHub(); const f = tmpFile(); const s = mk(gh, { debounceMs: 60 });
  await s.init(f); const db = dbm.open(f); s.attach(db); bootstrapAdmin(db, { ADMIN_EMAIL: 'a@example.com', ADMIN_PASSWORD: 'long-enough-1' });
  for (let i = 0; i < 25; i++) s.changed();
  await s.flush(); assert.equal(gh.puts, 1, '25 changes -> 1 upload');
  gh.file = Buffer.concat([gh.file, Buffer.from('x')]);          // someone else changed the file: our sha is now stale
  db.prepare("INSERT INTO settings(key,value) VALUES('n','1') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  s.changed(); await s.flush(); assert.equal(gh.puts, 2, 'conflict resolved by re-reading the sha');
  db.close(); gh.server.close();
});

test('failed upload is retried automatically', async () => {
  const gh = await fakeGitHub(); const f = tmpFile(); const s = mk(gh);
  await s.init(f); const db = dbm.open(f); s.attach(db); bootstrapAdmin(db, { ADMIN_EMAIL: 'a@example.com', ADMIN_PASSWORD: 'long-enough-1' });
  const realPut = gh.server.listeners('request')[0]; let down = true;
  gh.server.removeAllListeners('request');
  gh.server.on('request', (req, res) => { if (down && req.method === 'PUT') { res.writeHead(503); return res.end('{}'); } realPut(req, res); });
  s.changed(); await s.flush(); assert.equal(gh.puts, 0, 'upload failed');
  down = false; await new Promise(r => setTimeout(r, 400));
  assert.equal(gh.puts, 1, 'retried and saved');
  db.close(); gh.server.close();
});
