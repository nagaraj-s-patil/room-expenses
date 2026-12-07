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

## Put it online (no laptop needed)

GitHub stores the code. It cannot run this server (GitHub Pages only hosts static sites), so connect the repo to a host that runs Docker **and keeps a permanent disk**. Without a permanent disk the database is erased on every restart.

**Easiest: Render** (about $7/month for the web service plus $0.25 per GB per month for the disk; check [render.com/pricing](https://render.com/pricing) before paying). Everything is done in a browser:

1. Sign up at render.com with GitHub and allow access to this repository.
2. **New → Blueprint**, choose this repo (it reads `render.yaml`).
3. Fill `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD`, add a card, **Apply**.
4. Open the `https://...onrender.com` address, sign in, then delete `ADMIN_PASSWORD` in Render → Environment.
5. In **Admin**, add everyone and send them the address and temporary passwords.

Other options: any VPS, home PC or Raspberry Pi with `docker compose up -d` (see `docker-compose.yml`, put Caddy or Cloudflare Tunnel in front for HTTPS), or any host that runs Docker with a volume mounted at `/data`. Free tiers usually have no permanent disk; Northflank's free sandbox lists volumes but I have not tested it.

The Docker image has not been built by the author's test environment; the first deploy is the real test. **Always** serve over HTTPS and keep `TRUST_PROXY=1`.

### Settings (environment variables)

| Variable | Meaning |
|---|---|
| `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD` | Used only on the first start to create the admin. Password optional (random one is printed once). |
| `DB_FILE` | Database path. Default `data/expenses.db` (Docker: `/data/expenses.db`). |
| `PORT` | Default 3000. |
| `TRUST_PROXY` | `1` behind an HTTPS proxy. |
| `COOKIE_SECURE` | `1` to force Secure cookies. |

### Backups

Admin page → **Download backup** (works on a phone). Save the file to Google Drive weekly. It contains hashed passwords, so keep it private.

On a server you can also run `node scripts/backup.js` (safe while running). To restore, stop the app and replace the database file. **No permanent disk and no backups means losing your data.**

## Who can do what

| Action | Member | Admin |
|---|---|---|
| Add expense (any time, any payer) | yes | yes |
| Edit an expense | own entries, once | any, always |
| Unlock another edit / delete expense | no | yes |
| Record a payment | only ones they make or receive | any |
| Change Paid back to Pending, delete payment | no | yes |
| Add or disable people, items, settings; download backup | no | yes |
| Read all expenses, balances, audit log | yes | yes |

## Tests

```bash
npm test
```

27 automated tests cover the money maths (no paise lost, 300 random scenarios settle to zero), the one-time-edit rule, permissions, payments, the audit log, login limits, CSRF and CSV safety.

## Honest limits

- Sign-in is email and password, not "Sign in with Google". Nobody can read or change passwords; the admin resets them (the app shows a temporary one to hand over). The app sends no emails.
- The audit log cannot be changed through the app, but whoever controls the server and database file can change anything.
- Built for a small group on one server. It is not designed for hundreds of users.
- Do not make the repository public if you keep real data in it. Data is stored outside Git (`data/` is ignored).
