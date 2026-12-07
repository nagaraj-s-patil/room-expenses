'use strict';
// Free-hosting persistence: keeps the SQLite database in a PRIVATE GitHub repository.
//  - On start, if there is no local database (fresh free container), it is restored from GitHub.
//  - After every change, a snapshot is pushed to GitHub (debounced), and again on shutdown.
// Safety rule: if GitHub cannot be reached or the file is invalid, the app REFUSES to start. It never starts
// empty and then overwrites a good backup.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

function createSync({ repo, token, filePath = 'expenses.db', branch = 'main', api = 'https://api.github.com', debounceMs = 15000, retryMs = 60000, log = console }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('GH_BACKUP_REPO must look like owner/repo');
  const url = `${api}/repos/${repo}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}`;
  const base = { Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'room-expenses' };
  let sha;            // undefined = unknown, null = file does not exist yet, string = current blob sha
  let db = null, timer = null, current = null, dirty = false;

  async function verifyRepo() {
    const r = await fetch(`${api}/repos/${repo}`, { headers: { ...base, Accept: 'application/vnd.github+json' } });
    if (r.status === 401) throw new Error('GH_BACKUP_TOKEN was rejected by GitHub (wrong or expired token).');
    if (r.status === 404) throw new Error(`GitHub repository ${repo} not found, or the token cannot see it.`);
    if (!r.ok) throw new Error(`GitHub returned ${r.status} while checking ${repo}.`);
    const j = await r.json();
    if (j.private === false) throw new Error(`${repo} is PUBLIC. The backup holds your data, so make that repository private first.`);
    if (j.permissions && j.permissions.push === false) throw new Error('GH_BACKUP_TOKEN has read-only access. Give it Contents: Read and write.');
  }

  async function meta() {
    const r = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, { headers: { ...base, Accept: 'application/vnd.github+json' } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`GitHub returned ${r.status} while reading the backup.`);
    return (await r.json()).sha;
  }

  async function restore(file) {
    const r = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, { headers: { ...base, Accept: 'application/vnd.github.raw+json' } });
    if (r.status === 404) return false;
    if (!r.ok) throw new Error(`GitHub returned ${r.status} while restoring the backup.`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 512 || buf.subarray(0, 15).toString('latin1') !== 'SQLite format 3') throw new Error(`The file ${filePath} in ${repo} is not a valid database. Not starting.`);
    fs.writeFileSync(file, buf);
    return true;
  }

  async function init(dbFile) {
    await verifyRepo();
    const have = fs.existsSync(dbFile) && fs.statSync(dbFile).size > 0;
    let how;
    if (have) how = 'local database found, will back it up';
    else how = (await restore(dbFile)) ? 'restored the database from GitHub' : 'no backup yet, starting fresh';
    sha = await meta();
    return how;
  }

  async function push() {
    const tmp = path.join(os.tmpdir(), `sync-${crypto.randomUUID()}.db`);
    let buf;
    try { db.prepare('VACUUM INTO ?').run(tmp); buf = fs.readFileSync(tmp); } finally { fs.rmSync(tmp, { force: true }); }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (sha === undefined) sha = await meta();
      const r = await fetch(url, {
        method: 'PUT', headers: { ...base, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: `Backup ${new Date().toISOString()}`, content: buf.toString('base64'), branch, ...(sha ? { sha } : {}) }),
      });
      if (r.ok) { sha = (await r.json()).content.sha; return; }
      if (r.status === 409 || r.status === 422) { sha = undefined; continue; } // stale sha: look it up again
      throw new Error(`GitHub returned ${r.status} while saving the backup.`);
    }
    throw new Error('GitHub kept rejecting the backup (conflict).');
  }

  function run() {
    if (current) { dirty = true; return current; }
    current = (async () => {
      try { do { dirty = false; await push(); } while (dirty); }
      catch (e) { log.error('GitHub backup failed (will retry):', e.message); retryLater(); }
      finally { current = null; }
    })();
    return current;
  }
  function retryLater() { if (!timer) { timer = setTimeout(() => { timer = null; run(); }, retryMs); timer.unref?.(); } }
  function changed() { if (!timer) { timer = setTimeout(() => { timer = null; run(); }, debounceMs); timer.unref?.(); } }
  async function flush() { if (timer) { clearTimeout(timer); timer = null; } await run(); }

  return { init, attach: d => { db = d; }, changed, flush };
}

module.exports = { createSync };
