# Database — AI Call Intelligence Platform

> ⚠️ **WARNING: Every migration must be reviewed and approved before it is executed.**
> Never run a migration against any database (local, staging or production) without review.
> Always take a backup before running migrations on staging or production.

## 1. Database

| Item | Value |
|---|---|
| Database engine | PostgreSQL 18 (local: native Windows installation, port 5432) |
| Database name | `ai_call_intelligence` |
| Character encoding | UTF-8 (required for Tamil text) |
| Migration approach | Plain PostgreSQL SQL files (no ORM-generated migrations) |

## 2. Tenant architecture (shared database)

All organizations (companies) share **one** PostgreSQL database and **one** set of tables.

- Every organization-owned row carries an `organization_id` column, or has an equivalent
  enforced relationship to an organization. *(SRS §17 — mandatory)*
- Tenant isolation must be enforced at the **backend and database-access levels**, not only
  in the frontend. *(SRS §12 — mandatory)*
- A company must never access another company's recordings, transcripts, employee
  information, AI reports or dashboard data. *(SRS §12 — mandatory)*
- Database-level enforcement mechanisms (for example PostgreSQL Row-Level Security) are
  planned in `012_create_tenant_security.sql`. The exact mechanism is an
  **implementation choice** and will be reviewed before it is written.

## 3. Roles

The SRS (§2) defines four roles. These are **mandatory**:

1. Super Admin — manages the whole SaaS platform (not tied to one organization).
2. Company Admin / CEO — manages one organization.
3. Manager / Team Leader — manages assigned team members.
4. Telecaller / Employee — uploads recordings and views own results.

## 4. Migration files

### Naming convention

```
NNN_short_description.sql
```

- `NNN` — three-digit sequence number (`001`, `002`, …). Files run in this order.
- `short_description` — lowercase words separated by underscores, starting with a verb
  (for example `create_`, `add_`, `alter_`).

### Planned migrations

| File | Purpose |
|---|---|
| `001_create_organizations.sql` | Organizations (tenants) |
| `002_create_roles_and_permissions.sql` | The four SRS roles and their permissions |
| `003_create_users.sql` | Login accounts |
| `004_create_departments.sql` | Departments / teams within an organization |
| `005_create_employees.sql` | Employee profiles, department and manager assignment |
| `006_create_call_recordings.sql` | Uploaded call recordings: upload details (customer reference, call category, product, outcome, user-entered description), consent, storage key, upload and processing status, retention |
| `007_create_recording_metadata.sql` | Technical audio metadata (codec, sample rate, channels, bitrate) |
| `008_create_audit_logs.sql` | Audit trail |
| `009_create_notifications.sql` | In-app notifications |
| `010_create_subscriptions.sql` | Subscription structure (billing rules NOT active until the commercial phase — SRS §13) |
| `011_create_usage_logs.sql` | Usage tracking |
| `012_create_tenant_security.sql` | Database-level tenant isolation |
| `013_create_indexes_and_constraints.sql` | Performance indexes and cross-table constraints |

> **Current status:** all migration files are **empty placeholders**. No tables exist yet.

## 5. Migration execution policy

1. **Review first.** Every migration is reviewed and approved before it runs.
2. **Run in order.** Migrations always run in ascending number order.
3. **One transaction per file.** Each file runs inside a single transaction, so a failure
   leaves the database unchanged (for example `psql -v ON_ERROR_STOP=1 --single-transaction -f <file>`).
4. **Never edit an applied migration.** If a change is needed after a migration has run,
   create a **new** migration with the next number.
5. **Track what has run.** *(Implementation choice — to be approved.)* A small tracking table
   (for example `schema_migrations`) will record which files have been applied, so no file
   runs twice.
6. **Backup before production.** Take a database backup before running migrations on
   staging or production.
7. **No secrets in SQL files.** Passwords, API keys and real personal data never go into
   migration or seed files.

## 5a. Database roles (created by a DBA, never stored in SQL files)

Migration `012` creates two **NOLOGIN group roles** and their privileges:

| Group role | Used by | Row-Level Security |
|---|---|---|
| `ai_call_app` | Backend + AI worker for normal tenant requests | Always enforced |
| `ai_call_platform` | Super Admin endpoints and cross-tenant system jobs only | Bypassed (login role has `BYPASSRLS`) |

After migrations run, a DBA creates the **login** roles manually, choosing strong
passwords that go only into the server's secret store / `.env` (never into Git):

```sql
CREATE ROLE <app_login_name> LOGIN PASSWORD '<strong password>' IN ROLE ai_call_app;
CREATE ROLE <platform_login_name> LOGIN BYPASSRLS PASSWORD '<strong password>' IN ROLE ai_call_platform;
```

`BYPASSRLS` is not inherited through role membership, so it must be set on the
platform login role itself. The application must **never** connect as `postgres`
or as the table owner.

## 6. Audio storage architecture

- **Audio files are NOT stored in PostgreSQL.** *(SRS §16 — AWS S3 or equivalent object storage)*
- Audio binaries are stored in private object storage:
  - Local development: **RustFS** (S3-compatible), bucket `call-recordings`.
  - Production: **AWS S3** (private bucket, encryption at rest).
- PostgreSQL stores only the **storage reference** (object key) and metadata, such as
  file size, format, duration, file hash (for duplicate detection) and processing status.
- Playback uses **time-limited signed URLs**, issued only to authorized users. *(SRS §16 — mandatory)*

## 7. Recording descriptions and summaries

The design supports both:

- **User-entered recording description** — typed by the employee at upload time.
- **AI-generated call summary** — produced in a later phase (SRS §7).

These are kept separate so AI output never overwrites what a person entered.

## 8. AI processing — deferred

The following SRS entities are **deferred to a later implementation phase** and are
intentionally **not** part of these migrations:

- Transcriptions
- Transcript_Segments
- AI_Analysis
- Evaluation_Categories
- Evaluation_Scores
- AI_Feedback
- Call_Outcomes *(as an AI-analysis entity)*
- Performance_Reports

They will be added later as new, numbered migrations (`014_…` onward). The tables
created now are designed so these can be added **without a major redesign**.

## 9. Folder layout

```
database/
├── migrations/   Numbered SQL migration files (run in order)
├── schema/       Schema documentation (see schema/README.md)
├── seeds/        Development seed data (see seeds/README.md)
└── README.md     This file
```
