# AI Call Intelligence Platform

A multi-tenant web platform where companies upload recorded sales/support calls, manage their employees, and review call recordings.
Each company (an *organization*) sees only its own data. A platform **Super Admin** creates organizations and their first Company Admin.

| Part | Folder | Technology | Local port |
|---|---|---|---|
| Web app (browser UI) | `frontend/` | Next.js 15, React 19, Tailwind | **3000** |
| API | `backend/` | Node.js 24, TypeScript, Express 5, PostgreSQL (`pg`), Redis, S3 client | **4000** |
| Database | `database/` | PostgreSQL 18, plain SQL migrations (001-022), Row-Level Security | 56500 (staging) / 5432 (source scratch) |
| Job queue | Docker `redis` | Redis 7 | 56501 (staging) / 6379 (dev) |
| Audio storage | Docker `rustfs` | RustFS (S3-compatible, private) | 9100 (staging) / 9000 (dev) |
| AI worker | `ai-worker/` | Node.js (early stage: analysis, audio, evaluation, jobs) | - |
| Docs | `docs/` | Design, security and verification records | - |

> **Windows only for now.** The launchers are PowerShell scripts and some tools use `C:\ai-call-staging` (secrets, logs, backups).

---

## 1. What you need first

- **Windows 10/11**, **Node.js 24.11 or newer** (`node --version`)
- **Docker Desktop** (running, "Engine running")
- **PostgreSQL 18 client tools** so that `psql` works in PowerShell (`psql --version`)
- Git, and about 3 GB of free disk space

## 2. First-time setup (once per computer)

Run everything from the project folder, `C:\Ai-call`, in **PowerShell**.

### Step 1 - Install the packages
```powershell
cd C:\Ai-call\backend;  npm install
cd C:\Ai-call\frontend; npm install
```

### Step 2 - Build the staging database stack (Docker)
This creates the staging PostgreSQL 18 and Redis containers, the database `ai_call_staging`, its roles, applies migrations 001-020,
and creates one Super Admin and one demo organization. It generates the passwords for you and **never prints them**.
```powershell
cd C:\Ai-call
node database\staging\setup-staging.mjs
```
It refuses to run if the containers or secrets already exist, and it never deletes data. The generated secrets go to
`C:\ai-call-staging\secrets\` (readable only by your Windows user):

| File | Contains |
|---|---|
| `staging.env` | database, JWT and Redis values for the backend |
| `credentials.txt` | the Super Admin login and the demo company admin login |
| `pgpass.conf` | database passwords used by the command-line tools |

### Step 3 - Apply the two newer migrations (021 and 022)
The setup script stops at 020. Apply 022 (new company admins are created without a forced password change):
```powershell
$env:PGPASSFILE = 'C:\ai-call-staging\secrets\pgpass.conf'
psql -X -w -h 127.0.0.1 -p 56500 -U m1s_migrator -d ai_call_staging -v ON_ERROR_STOP=1 --single-transaction -f database\migrations\022_new_company_admin_no_forced_password_change.sql
```
`021_report_rizz_tech_employees.sql` is an optional report function that is hard-wired to the organization `h2h001` (Rizz Tech).
Apply it only if that organization exists on your machine.

### Step 4 - Storage for call audio (RustFS)
The easiest option is the development stack in `docker-compose.yml`. It starts Redis, RustFS and creates the private bucket `call-recordings`:
```powershell
cd C:\Ai-call
Copy-Item .env.example .env        # only if you do not have a .env yet (see Step 5)
docker compose up -d
```
Its S3 address is `http://127.0.0.1:9000` and its keys are the `DEV_S3_ACCESS_KEY` / `DEV_S3_SECRET_KEY` values in `.env`.

### Step 5 - Create your one root `.env`
There is **one** environment file for the whole project: `C:\Ai-call\.env` (git-ignored, never share it).
```powershell
Copy-Item C:\Ai-call\.env.example C:\Ai-call\.env
notepad C:\Ai-call\.env
```
Replace every `CHANGE_ME`:
- the database, `JWT_SECRET`, `PLATFORM_JWT_SECRET`, `PLATFORM_RATE_LIMIT_HMAC_SECRET` values: copy them from `C:\ai-call-staging\secrets\staging.env`
  (or generate your own long random values for the secrets);
- `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`: your RustFS address and keys from Step 4 (for the dev stack: `http://127.0.0.1:9000` and the `DEV_S3_*` values);
- `DEV_REDIS_PASSWORD`, `DEV_S3_ACCESS_KEY`, `DEV_S3_SECRET_KEY`: choose any strong values (used only by `docker compose`).

Keep values free of spaces, quotes, `#` and `$`. The sections of `.env` are: **Backend (staging)**, **Frontend** (`NEXT_PUBLIC_*`) and **Docker dev stack** (`DEV_*`).

## 3. Run the project (every day)

Open **two PowerShell windows**.

**Window 1 - backend (port 4000)**
```powershell
cd C:\Ai-call\backend
npm run dev
```
It starts the staging containers if they are stopped, checks (read-only) that the database, its schema and Redis are ready, then starts the API.
If something is wrong it stops with a clear message instead of failing later.

**Window 2 - frontend (port 3000)**
```powershell
cd C:\Ai-call\frontend
npm run dev
```

Open **http://localhost:3000/login**.

| Who | Organization code | Login ID / password |
|---|---|---|
| **Super Admin** | leave **blank** | from `C:\ai-call-staging\secrets\credentials.txt` |
| Demo company admin | `STG-DEMO` | from `C:\ai-call-staging\secrets\credentials.txt` |
| Any company you create | its organization code | the administrator's email and the password you set |

Stop a server with **Ctrl+C** in its window. Do not start a second backend or frontend while one is running (the launcher refuses and explains).

### Alternative: run everything in Docker (profile `staging`)
`docker-compose.yml` can also run the complete staging stack in containers: PostgreSQL 18, Redis, RustFS (with its private bucket),
the **backend** (built from `backend/Dockerfile`) and the **frontend** (built from `frontend/Dockerfile`). Use this **instead of** `npm run dev`
(both use ports 3000 and 4000).
```powershell
cd C:\Ai-call

# Only if this PC already has the hand-made staging containers from setup-staging.mjs (same container names):
# remove just those three CONTAINERS. The data lives in the Docker volumes aicall-staging-pgdata and aicall-staging-rustfs-data and is kept.
docker rm -f aicall-staging-pg aicall-staging-redis aicall-staging-rustfs

docker compose --profile staging up -d --build     # build the two images and start everything
docker compose --profile staging ps                # status and health of every container
docker compose --profile staging logs -f backend   # follow the backend log (Ctrl+C leaves the container running)
docker compose --profile staging down              # stop and remove the containers; the DATA VOLUMES are kept
```
Open **http://localhost:3000**. Never add `-v` to `down`: that deletes the data volumes (the database and the audio).
On a brand-new PC run `node database\staging\setup-staging.mjs` first (it creates the database, roles, migrations and the Super Admin; a bare
PostgreSQL container is empty), then hand the containers over to Compose with the commands above. In Docker the backend reaches storage by its
container name (`S3_ENDPOINT`), while playback links are signed for `S3_PUBLIC_ENDPOINT` (default `http://127.0.0.1:9100`) because the browser must reach it.

## 4. Everyday tasks

**Create a company (organization)**
Sign in as Super Admin, open **Company Accounts**, click **New organization**, fill in the company, code, administrator name and email,
and **type the administrator's permanent password** (at least 12 characters). The administrator can sign in right away.
The password is stored only as an Argon2id hash and cannot be shown again.

**Create another Super Admin** (no screen does this; it is a database-administrator action)
```powershell
cd C:\Ai-call
node database\staging\create-super-admin.mjs --check    # read-only: lists existing Super Admins
node database\staging\create-super-admin.mjs            # asks for name, email and the password twice (hidden)
```

**Check or control the staging backend**
```powershell
cd C:\Ai-call
node database\staging\staging-ctl.mjs status     # RUNNING / DOWN / FOREIGN (a process this tool did not start holds port 4000)
node database\staging\staging-ctl.mjs start
node database\staging\staging-ctl.mjs stop
cd backend; npm run dev:check                    # run every startup check without starting anything
```

**Run the tests and checks**
```powershell
cd C:\Ai-call\backend;  npm test;  npm run typecheck;  npm run build
cd C:\Ai-call\frontend; npm test;  npm run typecheck;  npm run lint
```
Do **not** run `npm run build` in `frontend/` while `npm run dev` is running: both use the `.next` folder and the page loses its styling.

**The old source scratch database** (migration level 001-017, only for comparison)
```powershell
cd C:\Ai-call\backend; npm run dev:source        # uses backend\.env
```
The current code needs migration 020 (`users.must_change_password`), so the source scratch database cannot serve the app; the launcher refuses it.

## 5. Ports and containers

| What | Address |
|---|---|
| Web app | http://localhost:3000 |
| API health | http://localhost:4000/health |
| Staging PostgreSQL | 127.0.0.1:**56500**, database `ai_call_staging` |
| Staging Redis | 127.0.0.1:**56501** (no password) |
| Staging RustFS | 127.0.0.1:**9100** (console 9101), bucket `call-recordings` |
| Dev Redis / RustFS (`docker compose up -d`) | 127.0.0.1:6379 / 127.0.0.1:9000 (console 9001) |
| Backend / frontend containers (`--profile staging`) | 127.0.0.1:4000 / 127.0.0.1:3000 (same ports as `npm run dev`) |
| Source scratch PostgreSQL (Windows service) | 127.0.0.1:5432 |

## 6. Project layout
```
backend/            API: src/modules (auth, employees, recordings, platform, ...), src/middleware, src/database, tests/
frontend/           Next.js app: src/app (login, dashboard, employees, recordings, super-admin/*), tests/
database/
  migrations/       001-022 (apply in order; never edit an applied one - add a new one)
  rollback/         rollback files for 018-022
  staging/          setup-staging.mjs, staging-ctl.mjs, create-super-admin.mjs, verify-staging.mjs
  verification/     rehearsal and verification scripts
ai-worker/          AI analysis worker (early stage)
docs/               DATABASE, SECURITY, SUPER_ADMIN records and procedures
docker-compose.yml  dev Redis + RustFS (default) and the full staging stack (profile "staging": database, Redis, RustFS, backend, frontend)
backend/Dockerfile, frontend/Dockerfile   images used by the "staging" profile (with .dockerignore files that keep .env and node_modules out)
.env.example        template for the ONE root .env
```

## 7. Security rules (important)

- Every company's data is isolated by PostgreSQL **Row-Level Security**; the API sets the tenant context from the verified login token. Never set it by hand.
- Passwords are hashed with Argon2id. The password hash, tokens and `.env` values must never be logged, pasted into chats, or committed.
- Only a database superuser may create a Super Admin (database rule). The Super Admin screens cannot create one.
- The platform database login can read only what the platform needs (for example it cannot read `employees` details or `password_hash`).
- Migrations are reviewed before they are applied; each new one has a rollback file.

## 8. Troubleshooting

| Message / symptom | Meaning and fix |
|---|---|
| Dashboard says **"The service is temporarily unavailable"** | The API is running against a database without migration 020, or a dependency is down. Run `cd backend; npm run dev:check`. Use `npm run dev` (staging), not `dev:source`. |
| `PREFLIGHT FAILED: DATABASE SCHEMA TOO OLD` | That database lacks `users.must_change_password`. Use the staging database (`npm run dev`). |
| `Docker Desktop is not running` | Start Docker Desktop, wait for "Engine running", then run the command again. |
| `Port 4000/3000 is occupied by PID ...` | Something else is using the port. Stop it with Ctrl+C in the terminal that started it. `node database\staging\staging-ctl.mjs status` shows who owns port 4000. |
| Login page has no styling (plain text) | Corrupt `frontend\.next` cache. Stop the frontend, delete `frontend\.next`, run `npm run dev` again. |
| "You must change your temporary password" | The account still has the temporary-password flag (older accounts). New organizations no longer create it. |
| Recording will not play | The audio file is missing from storage or RustFS is down. Check the storage address and keys in `.env`. |

## 9. More documentation

- `database/README.md` - tenant architecture, Row-Level Security, roles and migration rules
- `docs/DATABASE/` - migration approvals, staging deployment record, owner decisions
- `docs/SECURITY/platform-endpoint-permission-matrix.md` - what the Super Admin API may read and write
- `docs/SUPER_ADMIN/` - Super Admin design notes
