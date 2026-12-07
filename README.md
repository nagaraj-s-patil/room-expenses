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

## Put it online for free (no laptop needed)

GitHub stores the code but cannot run the server. Render's free web service can. It forgets its files whenever it sleeps or restarts, so the app saves the database into a **private GitHub repository** after every change (debounced, and again on shutdown) and restores it on start. If GitHub cannot be reached or the file is invalid, the app refuses to start rather than start empty.

1. Create a **private** repo `room-expenses-data` with a README.
2. GitHub → Settings → Developer settings → Fine-grained tokens: access to **only that repo**, permission **Contents: Read and write**, longest expiry.
3. Render → New → Web Service → this repo → Language **Docker** → Instance type **Free**. Environment variables:
   `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD`, `TRUST_PROXY=1`, `GH_BACKUP_REPO=<you>/room-expenses-data`, `GH_BACKUP_TOKEN=<token>`.
4. Open the `https://...onrender.com` address, sign in, delete `ADMIN_PASSWORD`, add people in **Admin**.

Free-tier limits: sleeps after 15 minutes idle (about 1 minute to wake, nothing is lost); 750 free instance hours per month; when the token expires saving stops until you update `GH_BACKUP_TOKEN`; do not redeploy while people are entering expenses (two instances overlapping can overwrite each other).

**Paid option** (about $7/month plus $0.25 per GB for a permanent disk, check [render.com/pricing](https://render.com/pricing)): use the Blueprint `render.yaml`, no GitHub backup needed.

Other hosts: any VPS, home PC or Raspberry Pi with `docker compose up -d` (put Caddy or Cloudflare Tunnel in front for HTTPS).

Status: the sync logic is covered by tests against a fake GitHub server and an end-to-end sleep/wipe/restore run. It has not yet been run against real Render and GitHub, and the Docker image has not been built in the author's environment. Always serve over HTTPS and keep `TRUST_PROXY=1`.

### Settings (environment variables)

| Variable | Meaning |
|---|---|
| `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD` | Used only on the first start to create the admin. Password optional (random one is printed once). |
| `DB_FILE` | Database path. Default `data/expenses.db` (Docker: `/data/expenses.db`). |
| `PORT` | Default 3000. |
| `TRUST_PROXY` | `1` behind an HTTPS proxy. |
| `COOKIE_SECURE` | `1` to force Secure cookies. |
| `GH_BACKUP_REPO`, `GH_BACKUP_TOKEN` | Free hosting: keep the database in this private GitHub repo (`owner/repo`). Set both or neither. Optional `GH_BACKUP_PATH` (default `expenses.db`), `GH_BACKUP_BRANCH` (default `main`). |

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

33 automated tests cover the money maths (no paise lost, 300 random scenarios settle to zero), the one-time-edit rule, permissions, payments, the audit log, login limits, CSRF and CSV safety.

## Honest limits

- Sign-in is email and password, not "Sign in with Google". Nobody can read or change passwords; the admin resets them (the app shows a temporary one to hand over). The app sends no emails.
- The audit log cannot be changed through the app, but whoever controls the server and database file can change anything.
- Built for a small group on one server. It is not designed for hundreds of users.
- Do not make the repository public if you keep real data in it. Data is stored outside Git (`data/` is ignored).
