'use strict';
// Safe online backup of the SQLite database (works while the app is running).
//   node scripts/backup.js [output-file]
// Default output: backups/expenses-YYYY-MM-DD-HHMM.db   (DB_FILE env var selects the source database)
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const src = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'expenses.db');
if (!fs.existsSync(src)) { console.error('Database not found: ' + src); process.exit(1); }
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
const out = path.resolve(process.argv[2] || path.join(__dirname, '..', 'backups', `expenses-${stamp}.db`));
fs.mkdirSync(path.dirname(out), { recursive: true });
if (fs.existsSync(out)) { console.error('Refusing to overwrite ' + out); process.exit(1); }
const db = new DatabaseSync(src, { readOnly: true });
db.prepare('VACUUM INTO ?').run(out);
db.close();
console.log('Backup written to ' + out);
