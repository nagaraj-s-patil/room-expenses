# Room Expenses

A small web app for sharing daily room expenses (banana, eggs, milk, anything) between friends. It works out who paid, who owes, and who should pay whom. It runs in any phone or computer browser.

- **Sign in by email.** The app knows who is entering an expense: *Entered by* and *Paid by* fill in automatically.
- **Date and time are filled in automatically** (current time). Anyone can change them.
- **Members edit their own entry once.** The admin can edit, delete or unlock anything.
- **Admin adds people and items.** No limit of three; the admin decides.
- **Automatic split and settle-up.** Equal split by default, or choose who shares each expense. "Who pays whom" uses the fewest payments. Marking a payment as Paid updates every balance.
- **Audit log.** Who created or changed what, with previous and new value. Visible to everyone, editable by no one in the app.
- **Mobile friendly**, light and dark mode, Indian Rupee format (₹1,23,456.00), export to CSV.

No database server and no npm packages. Node.js 22.13 or newer, SQLite file storage.

**Guides (PDF):** [`docs/Member_Guide.pdf`](docs/Member_Guide.pdf) for everyone in the room, [`docs/Admin_Guide.pdf`](docs/Admin_Guide.pdf) for the admin (setup, hosting, backups).

## Run it on your computer

```bash
git clone https://github.com/<you>/room-expenses.git
cd room-expenses
ADMIN_EMAIL=you@example.com ADMIN_NAME=Nagaraj npm start
```

The first start creates the admin account and prints a temporary password once. Open <http://localhost:3000>, sign in, choose a new password, then add people in **Admin**.

## Put it online (so everyone can use it)

GitHub stores the code. It cannot run this server for you (GitHub Pages only hosts static sites). Pick one:

| Option | Notes |
|---|---|
| **Docker on any VPS, home PC or Raspberry Pi** | `cp .env.example .env`, edit it, `docker compose up -d`. Put Caddy or Cloudflare Tunnel in front for HTTPS. |
| **Render** (`render.yaml` included) | Needs a plan with a **persistent disk**. Without one, the database is erased on every restart. Check current pricing. |
| **Any host that runs Docker + a volume** | Mount a volume at `/data`. |

**Always** serve it over HTTPS and set `TRUST_PROXY=1` (or `COOKIE_SECURE=1`).

### Settings (environment variables)

| Variable | Meaning |
|---|---|
| `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD` | Used only on the first start to create the admin. Password optional (random one is printed once). |
| `DB_FILE` | Database path. Default `data/expenses.db` (Docker: `/data/expenses.db`). |
| `PORT` | Default 3000. |
| `TRUST_PROXY` | `1` behind an HTTPS proxy. |
| `COOKIE_SECURE` | `1` to force Secure cookies. |

### Backups

```bash
node scripts/backup.js            # writes backups/expenses-YYYYMMDD-HHMM.db, safe while running
```

Run it daily with cron and copy the file somewhere else. To restore, stop the app and replace the database file. **Hosting without a persistent disk plus no backups means losing your data.**

## Who can do what

| Action | Member | Admin |
|---|---|---|
| Add expense (any time, any payer) | yes | yes |
| Edit an expense | own entries, once | any, always |
| Unlock another edit / delete expense | no | yes |
| Record a payment | only ones they make or receive | any |
| Change Paid back to Pending, delete payment | no | yes |
| Add or disable people, items, settings | no | yes |
| Read all expenses, balances, audit log | yes | yes |

## Tests

```bash
npm test
```

26 automated tests cover the money maths (no paise lost, 300 random scenarios settle to zero), the one-time-edit rule, permissions, payments, the audit log, login limits, CSRF and CSV safety.

## Honest limits

- Sign-in is email and password, not "Sign in with Google". Nobody can read or change passwords; the admin resets them (the app shows a temporary one to hand over). The app sends no emails.
- The audit log cannot be changed through the app, but whoever controls the server and database file can change anything.
- Built for a small group on one server. It is not designed for hundreds of users.
- Do not make the repository public if you keep real data in it. Data is stored outside Git (`data/` is ignored).
