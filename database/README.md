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
- Database-level enforcement is implemented in `012_create_tenant_security.sql`
  using PostgreSQL Row-Level Security (RLS) — see section 2a. *(Approved implementation choice.)*
- Cross-organization links are impossible at the schema level: child tables use
  **composite foreign keys** `(id, organization_id)` that point to a matching
  `UNIQUE (id, organization_id)` key on the parent (`uq_users_id_org`,
  `uq_departments_id_org`, `uq_employees_id_org`, `uq_call_categories_id_org`,
  `uq_product_services_id_org`, `uq_call_recordings_id_org`).

## 2a. Row-Level Security and tenant context

- RLS is **enabled and FORCED** on every tenant table: `organizations`, `users`,
  `departments`, `employees`, `call_categories`, `product_services`,
  `call_recordings`, `recording_metadata`, `audit_logs`, `notifications`,
  `organization_subscriptions`, `usage_logs`.
- Each table has a **RESTRICTIVE** `*_tenant_guard` policy (row must belong to the
  current organization) plus a **PERMISSIVE** `*_tenant_access` policy.
  `notifications` additionally limits read/update to the recipient user.
- Global reference tables without `organization_id` (`roles`, `permissions`,
  `role_permissions`, `subscription_plans`) have no RLS and are read-only for tenants.
- **Tenant context contract (backend):** every tenant request runs in one transaction
  and first calls
  `SELECT set_config('app.current_organization_id', $1, true), set_config('app.current_user_id', $2, true);`
  with values taken from the verified token. `true` = transaction-local, so context is
  cleared at COMMIT/ROLLBACK and cannot leak between pooled connections. Never use
  session-level `SET`. Missing context = zero rows (fails closed).
- Superusers and roles with `BYPASSRLS` ignore RLS. The application must therefore
  never connect as `postgres`, as the table owner, or with `BYPASSRLS` for tenant traffic.
- RLS does **not** implement role rules inside an organization (employee sees own
  recordings, manager sees own team, download permission). Those remain backend rules.

## 2b. Platform Super Admin rules (approved decisions 8 and 9)

Enforced by trigger `trg_users_enforce_role_rules` (migration 012) on every INSERT and
UPDATE of `users`:

| Rule | Enforcement |
|---|---|
| `SUPER_ADMIN` account ⇒ `organization_id IS NULL` | Trigger raises `check_violation` |
| Any other role ⇒ `organization_id IS NOT NULL` | Trigger raises `check_violation` |
| Only a superuser or a member of `ai_call_platform` may create a `SUPER_ADMIN`, assign the `SUPER_ADMIN` role, or modify an existing `SUPER_ADMIN` account | Trigger raises `insufficient_privilege`; tenant traffic (`ai_call_app`) is always refused |

The rule depends on the seeded role code being exactly `SUPER_ADMIN`. Rows that
existed before migration 012 are not re-validated automatically. Before 012 runs on
the real database, the read-only check in section 10, item 1 is **mandatory**; any
violation stops the rollout.

**Platform identity — two definitions (known, approved for later alignment).** The
`users` trigger in migration 012 accepts a superuser or any member of
`ai_call_platform`. Migration 014 (audit controls) is stricter: a superuser, or a role
that can log in, has `BYPASSRLS` set directly on itself, and inherits
`ai_call_platform` privileges (`pg_has_role(..., 'USAGE')`). Migrations 012 and 014
must not be edited; any alignment will be a future migration. Before production, every
platform LOGIN role must satisfy the stricter migration 014 conditions.

## 2c. Organization-managed lookup tables (approved decision 4)

`call_categories` and `product_services` (migration 006) belong to one organization.
`call_recordings.category_id` / `product_service_id` reference them through composite
same-organization foreign keys, so a recording can never use another organization's
values. Company administrators manage them through `ai_call_app` (SELECT, INSERT,
UPDATE under RLS). Values are retired with `status = 'inactive'`, never deleted.
Preventing new recordings from using an *inactive* value is a backend rule.

## 2d. Subscriptions (approved decision 5)

`subscription_plans` holds plan definitions; `organization_subscriptions` holds each
organization's subscription with a **copy** of the limits at subscription time.
`NULL` in any limit column means **unlimited**. Limits are stored, not enforced, by
the database. Additional usage charges and report-access rules are **not** modelled
(not yet approved).

## 2e. Automatic `updated_at` (approved decision 7)

Trigger function `set_updated_at()` (migration 013) sets `updated_at = CURRENT_TIMESTAMP`
on every UPDATE that actually changes the row, on these 11 tables: `organizations`,
`roles`, `users`, `departments`, `employees`, `call_categories`, `product_services`,
`call_recordings`, `recording_metadata`, `subscription_plans`,
`organization_subscriptions`. Tables without an `updated_at` column have no trigger.

## 2f. Platform audit controls (migration 014)

Trigger `trg_audit_logs_validate_actor` (function `audit_logs_validate_actor()`,
SECURITY INVOKER, fixed `search_path`, PUBLIC EXECUTE revoked) checks **every insert**
into `audit_logs`:

| Rule | Enforcement |
|---|---|
| Platform-level events use `organization_id = NULL` | Allowed only for the platform identity |
| Platform identity | Superuser, or a LOGIN role with `BYPASSRLS` set directly on itself that inherits `ai_call_platform` (`USAGE`). Group membership alone or `SET ROLE ai_call_platform` is **not** enough |
| `actor_type = 'system'` | Platform identity only |
| `actor_type = 'user'` | `user_id` must equal `app.current_user_id`; the user must exist and be `active` |
| Platform identity, user actor | Actor must be an active `SUPER_ADMIN` |
| Tenant identity, user actor | Actor must belong to the row's organization |

Tenant roles can never read or insert `organization_id = NULL` audit rows (RLS guard
in migration 012). Audit records are **append-only for normal database roles**:
triggers in migration 008 block UPDATE, DELETE and TRUNCATE on `audit_logs`, and
neither `ai_call_app` nor `ai_call_platform` is granted UPDATE, DELETE or TRUNCATE.
These protections do **not** bind privileged identities: the table owner and
superusers can alter or disable triggers and other database protections. Application
connections must therefore never use the table owner or a superuser. Historical rows
are never re-validated or changed by migration 014. Depends on the role code being
seeded exactly as `SUPER_ADMIN`.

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

### Migrations (run strictly in this order)

| File | Purpose |
|---|---|
| `001_create_organizations.sql` | Organizations (tenants) |
| `002_create_roles_and_permissions.sql` | Roles, permissions, role-permission mapping |
| `003_create_users.sql` | Login accounts |
| `004_create_departments.sql` | Departments within an organization |
| `005_create_employees.sql` | Adds superkeys `uq_departments_id_org`, `uq_users_id_org`; creates `employees` (department, optional login, manager) |
| `006_create_call_recordings.sql` | Lookup tables `call_categories`, `product_services`; `call_recordings` (upload details, consent, private storage key, file hash, upload/processing status, retention, soft delete) |
| `007_create_recording_metadata.sql` | Technical audio metadata (one row per recording) |
| `008_create_audit_logs.sql` | Append-only audit trail (UPDATE/DELETE/TRUNCATE blocked by triggers) |
| `009_create_notifications.sql` | In-app notifications (SRS §14 event types) |
| `010_create_subscriptions.sql` | Plan definitions and organization subscriptions (no billing rules) |
| `011_create_usage_logs.sql` | Append-only usage tracking with idempotency key |
| `012_create_tenant_security.sql` | RLS, tenant-context functions, login lookup, group roles and grants, SUPER_ADMIN / platform-account trigger |
| `013_create_indexes_and_constraints.sql` | Non-unique indexes and `updated_at` triggers |
| `014_create_platform_audit_controls.sql` | Validates the actor of every `audit_logs` insert (platform-level records, platform identity, active actors, platform-only system events) |
| `015`–`017` (`015_employee_uuid_expand.sql`, `016_employee_uuid_backfill_validate.sql`, `017_employee_uuid_cutover.sql`) | Employee BIGINT → UUID migration (expand, backfill and validate, cutover). **016 and 017 must be run by a role that bypasses row-level security** (see `../docs/DATABASE/uuid-migration-limitations-and-findings.md`). Rollbacks: `uuid_migration/`. Verification: `verification/uuid_rehearsal/` |
| `018_platform_identity_helper.sql` | Design D7: `app_is_platform_identity()` / `app_is_tenant_identity()` (SECURITY INVOKER, PUBLIC EXECUTE revoked) and the audit-trigger rewrite (superusers and other roles can no longer write audit rows). Rollback: `rollback/rollback_018_platform_identity_helper.sql` |
| `019_platform_least_privilege_grants.sql` | Design D9: replaces the broad `ai_call_platform` table grants with column-level grants per endpoint (`../docs/SECURITY/platform-endpoint-permission-matrix.md`). Rollback: `rollback/rollback_019_platform_least_privilege_grants.sql` |

The dedicated platform LOGIN (design D8) is **not** a migration (a migration owner must never be able to create a BYPASSRLS login): see `provisioning/D8_platform_login.sql` and its verifier. Both 018 and 019 were rehearsed, rolled back and re-applied on a disposable PostgreSQL 18 instance (`verification/platform_rehearsal/`); they have **not** been applied to any shared or production database.

Dependencies: 005 needs 001–004; 006 needs 005; 007 needs 006; 012 needs every table
from 001–011; 013 needs 001–012 (the `users` trigger in 012 references the
`ai_call_platform` role created earlier in 012); 014 needs 001–013 (it uses `users`,
`roles`, `audit_logs`, `app_current_user_id()` and the `ai_call_platform` role).

> **Execution status:** All 14 migrations have been applied successfully to the scratch
> database ai_call_intelligence_migration_test2. The real database migration status has
> not been independently verified. No connection to the real database was authorized.
> Do not infer migration status from schema exports alone.
>
> Scratch-database testing is **not** production verification. Applying any migration
> to the real database requires separate, explicit owner approval and the production
> pre-flight checklist in section 10.
>
> `../migrations_backup_before_approved_changes_20261121/` is a **backup copy only**.
> Never run files from it.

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

Migration `012` creates two **NOLOGIN group roles** if they do not already exist, and
stops with an error if an existing role of that name has LOGIN, SUPERUSER or BYPASSRLS.
PostgreSQL roles are server-wide (shared by every database on the server). Their
privileges in this database:

| Group role | Used by | Row-Level Security |
|---|---|---|
| `ai_call_app` | Backend + AI worker for normal tenant requests | Always enforced |
| `ai_call_platform` | Super Admin endpoints and cross-tenant system jobs only | Bypassed (login role has `BYPASSRLS`) |

After migrations run, a DBA creates the **login** roles manually, choosing strong
passwords that go only into the server's secret store / `.env` (never into Git):

```sql
CREATE ROLE <app_login_name> LOGIN PASSWORD '<strong password>' IN ROLE ai_call_app;
CREATE ROLE <platform_login_name> LOGIN BYPASSRLS INHERIT PASSWORD '<strong password>' IN ROLE ai_call_platform;
```

`BYPASSRLS` is not inherited through role membership, so it must be set on the
platform login role itself.

**INHERIT is mandatory for the platform login role.** In PostgreSQL 16+, privilege
inheritance is a property of each individual membership grant: the platform login's
membership in `ai_call_platform` must have `INHERIT TRUE`. The role's own `rolinherit`
attribute (`CREATE ROLE ... INHERIT`) only sets the default for memberships granted
afterwards; it does not guarantee inheritance for an existing membership. For an
already existing login role, grant the membership explicitly with
`GRANT ai_call_platform TO <platform_login_name> WITH INHERIT TRUE;`.
Migration `014` only treats a login as the platform identity when
`pg_has_role(<login>, 'ai_call_platform', 'USAGE')` is true, i.e. when the privileges
are actually inherited; a non-inheriting membership is treated as a tenant identity.

The application must **never** connect as `postgres` or as the table owner.

### Required login attributes and the backend's runtime identity check

The backend does not trust the login names in its configuration on their own. Since
Checkpoint 2.2 (G3), it checks every new database connection before using it, with one fixed,
read-only catalog query (`backend/src/database/login-identity.ts`).

If any check fails:
- the connection is closed and the request fails with a generic configuration error;
- only fixed check codes are logged, never role names;
- that pool stays disabled until the backend restarts.

| Requirement | App login (`DB_APP_USER`) | Platform login (`DB_PLATFORM_USER`) |
|---|---|---|
| `session_user` is the configured login, and `current_user = session_user` | required | required |
| SUPERUSER, CREATEROLE, CREATEDB, REPLICATION | must be absent | must be absent |
| BYPASSRLS on the login itself | must be absent | required |
| Membership that inherits privileges (`pg_has_role(..., 'USAGE')`) | in `ai_call_app` | in `ai_call_platform` |
| Membership, by any path, in the other group role | forbidden | forbidden |
| Membership, by any path, in a privileged role (see note 1) | forbidden | forbidden |
| ADMIN OPTION held by the login or by any role it belongs to | forbidden | forbidden |
| Ownership of the database, an application schema or an object in one (directly or through a role it belongs to) | forbidden | forbidden |
| Privileges granted directly to the login on application schemas or objects (see note 2) | forbidden | forbidden |
| CREATE on the database or an application schema; TRUNCATE on any table | forbidden | forbidden |
| DELETE on any table | forbidden | not checked (see note 3) |
| EXECUTE on `public.auth_find_login_accounts(text, text)` | required, without GRANT OPTION | forbidden |

Notes:
1. A privileged role is one with SUPERUSER, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION, or
   one of the built-in roles `pg_read_all_data`, `pg_write_all_data`, `pg_read_server_files`,
   `pg_write_server_files` and `pg_execute_server_program`.
2. A CONNECT grant on the database is allowed.
3. Migration 012 grants the platform role DELETE on `role_permissions`.

**PostgreSQL runtime verification is still pending.** The check has been unit-tested with
fabricated catalog rows only. It has not yet run against PostgreSQL; scratch validation (M1) is
pending. Until it has, check new logins manually with the read-only role inspection scripts.

**Recommended future manual DBA requirement (not applied anywhere):**
- In PostgreSQL 16+, a membership created with `IN ROLE` or `GRANT` has the SET option enabled by
  default, so the app login can `SET ROLE ai_call_app` and the platform login can
  `SET ROLE ai_call_platform`. Confirm the actual options with the read-only role inspection.
- Neither group role is privileged, so the runtime check allows this. But the logins never need
  it, because they use their privileges through inheritance.
- A DBA may later re-grant each login's group membership with the INHERIT option true and the SET
  option false (PostgreSQL 16+ membership options). Neither the backend nor these scripts do this.

## 5b. Sequence grants

ID columns use identity sequences; a role needs `USAGE` on a sequence to insert rows.

| Role | Sequences (USAGE only — no SELECT, no UPDATE/`setval`) |
|---|---|
| `ai_call_app` | 9: `audit_logs`, `call_categories`, `call_recordings`, `departments`, `employees`, `notifications`, `product_services`, `usage_logs`, `users` |
| `ai_call_platform` | All 13: the 9 above plus `organization_subscriptions`, `permissions`, `roles`, `subscription_plans` |

Each role only has sequences for tables it may INSERT into. No default privileges are
defined, so **every future table and sequence needs explicit grants** in its migration.

## 5c. Login lookup function

`auth_find_login_accounts(p_login_identifier TEXT, p_organization_code TEXT DEFAULT NULL)`
(migration 012) finds accounts at login, before the organization is known.

- SECURITY DEFINER (needed because RLS hides all users before login), fixed
  `search_path`, PUBLIC EXECUTE revoked, EXECUTE granted only to `ai_call_app`.
- Matches the email **or** employee code, ignoring case and trimming spaces from the
  typed value; the optional organization code must match exactly. Returns at most 5 rows.
- Returns only: `user_id`, `organization_id`, `organization_status`, `role_code`,
  `user_status`, `password_hash`. It does **not** filter by status.

Backend rules: give one generic "invalid credentials" error; if 2+ rows match, ask for
the organization code; reject non-active users and organizations before issuing any
token; send NULL (not `''`) when no organization code is given. **Password hashes must
never be sent to the frontend or written to any log.**

Additional backend rules (from Phase 1 testing, section 12): when no account matches,
still compare against a dummy password hash so response time does not reveal whether
an account exists; the organization code is matched case-sensitively (B-F4, deferred
DD-08b).

Open review items: B-F1 (this function can return Super Admin password hashes — a
separate platform login path is recommended, pending owner decision), B-F5 (inactive
employees, pending owner decision), B-F6 (least-privilege function owner before
production, pending owner decision).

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

They will be added later as new, numbered migrations. The tables created now are
designed so these can be added **without a major redesign**.

## 8a. Pending owner decisions (NOT implemented)

| Future migration | Topic | What needs approval |
|---|---|---|
| Number to be assigned | Organization settings (SRS §15) | Which settings are stored (retention policy, download permissions, report access, language preferences, scoring weights, evaluation templates), their defaults and who may change them |
| Number to be assigned | Authentication sessions / refresh tokens / password-reset tokens (SRS §18 access revocation) | Whether these live in PostgreSQL or Redis, token lifetimes, revocation rules |
| Number to be assigned | Align the platform-identity check in 012 with 014 | Deferred security hardening (decision 7) |

## 8b. Seed data

Seed data is kept **separate** from schema migrations (see `seeds/README.md`). The
initial organization is **Rizz Tech** (`organization_id` `h2h001`, organization code
`h2h2026`); no other organization (for example Durozen) is to be created.

## 9. Folder layout

```
database/
├── migrations/   Numbered SQL migration files (run in order)
├── migrations_backup_before_approved_changes_20261121/   Backup copy — never run
├── schema/       Schema documentation (see schema/README.md)
├── seeds/        Development seed data (see seeds/README.md)
└── README.md     This file
```

## 10. Production pre-flight checklist (NOT yet performed)

These are required **before** any migration is applied to the real database or any
production LOGIN role is created. Scratch testing does not replace them.

1. Inspect existing `users` (read-only) before migration 012: every `SUPER_ADMIN` must
   have `organization_id IS NULL`, every other role a non-NULL organization; role codes
   must match the seed. Any invalid row stops the rollout.
2. Check server-wide roles: `ai_call_app` / `ai_call_platform` must be NOLOGIN, not
   SUPERUSER and not BYPASSRLS; verify their role-membership relationships against
   the approved migration definitions (migration 012 creates the two group roles and
   grants no memberships between them). Any difference must be reviewed before rollout.
3. Platform LOGIN role: LOGIN + `BYPASSRLS` set directly + membership in
   `ai_call_platform` granted `WITH INHERIT TRUE` (migration 014 conditions).
4. Scratch databases must not stay reachable by production roles (remove them after
   authorized archival, or `REVOKE CONNECT ... FROM PUBLIC`) — owner decision.
5. The application must never connect as `postgres`, as the table owner, or with
   `BYPASSRLS` for tenant traffic.
6. Tenant context comes only from verified authentication, set with transaction-local
   `set_config(..., true)`; `organization_id` is never taken from a request body.
7. Audio storage stays private; secrets are filtered before audit logging.
8. A production backup is taken and a restore is tested.
9. Positive test of the production platform LOGIN role (deferred CP7): LOGIN +
   `BYPASSRLS` + `ai_call_platform` membership `WITH INHERIT TRUE`; approval of the
   production LOGIN role design is required first.
10. Required deferred items resolved or formally accepted: DD-01, DD-02, DD-03 (if the
    policy is adopted), DD-04, DD-05, DD-06, DD-07, DD-08a, DD-08c (section 12f).
11. Audit retention period set after legal/compliance review, and the controlled
    archive/deletion process approved (OD-2, section 12e).
12. Performance evidence for P-01 (login lookup) and a partitioning decision for P-02
    (audit_logs), using realistic synthetic data in a scratch database (section 12g).
13. Private object-storage verification (bucket not public; playback only through
    time-limited signed URLs).
14. Automated authentication, tenant-isolation and connection-pool tests pass against
    the Phase 2 backend.
15. Separate owner approval to migrate the real database.

## 11. Database safety restrictions

- Never run migrations or SQL against the real database without explicit owner approval.
- Never re-run an already applied migration; never edit an applied migration.
- Never store passwords, keys or real personal data in SQL, seed or documentation files.
- Never use superuser credentials in application configuration.
- Run every migration with `psql -v ON_ERROR_STOP=1 --single-transaction -X` and an
  explicit `-d` database name.
- During Phase 1 the real database `ai_call_intelligence` was never accessed. All
  migration and runtime testing used only `ai_call_intelligence_migration_test2`.
- Test scripts must start with the database guard (`lib_guard.sql`), run in one
  transaction and end with ROLLBACK; they never create roles or commit data.

## 12. Phase 1 verification record (2026-11-22)

Labels: **[Static review]** read from SQL files only · **[Runtime tested]** executed in
the scratch database · **[Not tested]** · **[Deferred]** · **[Requires production verification]**.

This record does **not** declare Phase 1 complete or production-ready. Static review is
not runtime proof, and scratch-database testing is not production verification.

### 12a. Migration files and hashes [Static review]

The 14 migrations in section 4, in order 001–014. SHA-256 of the files as of 2026-11-22:

| File | SHA-256 |
|---|---|
| 001_create_organizations.sql | 7c5ef526efdba4e93455ebc7c35eec796d99388874182d4deae7a05dc6f8a479 |
| 002_create_roles_and_permissions.sql | 8e0f134b94f355e02e156aed4a755bc6065372af3097105bdbd34e626a16a561 |
| 003_create_users.sql | d9b51842ade517ef0d05c097cb01fc6b61b67220e036dc9b7e287ab091e6c3ba |
| 004_create_departments.sql | 14031b916f9d855dad83a28b0d46227b35f161d6a9e4892f681a50f7cac4ad1e |
| 005_create_employees.sql | 4a0e0ed2f63da1a9393abf6bf8b3090555165cf6d4519d1eaadb5b6ee289b375 |
| 006_create_call_recordings.sql | 7a2318f577f883f50511db0dc60b92bb2cf105f9ab9b150ba7d2b13c4dbfeb60 |
| 007_create_recording_metadata.sql | 513709062544f2616d53e4c458b77d07c762656bfe4924e6f23de1d9d426cf2b |
| 008_create_audit_logs.sql | b84a527a37b842a84dcd204b0cdbf44cb6a6fe79f11ec948864549ebb0804c4a |
| 009_create_notifications.sql | 1a12c99fb33f0c6d71f1a90a20ba507ee71f1ebad75c315841d8f4fe9b1c1447 |
| 010_create_subscriptions.sql | d7502bc07b8cdc645c75e2e0c0301da0da27a23f3c0265d292da5ba1e1442235 |
| 011_create_usage_logs.sql | 9dfd8b2ae6648b754609d7e50433a64068d811bdd56a22c1a3f593062f87a838 |
| 012_create_tenant_security.sql | e9bab258d93016375a2d92821cc506191b9b33f789866310ec7007e14be51b27 |
| 013_create_indexes_and_constraints.sql | d9b0d13ece31d9cea7749af00efb0e9f71890f64ba7eea8154cb5a749cf66887 |
| 014_create_platform_audit_controls.sql | e0366343ac856238f638f514481f79f9ed9427746ccf156c798a45f3ba57b1e6 |

Migration status: applied to the scratch database `ai_call_intelligence_migration_test2`
only (see section 4). **The real database `ai_call_intelligence` was never accessed and
has not been migrated or verified.**

### 12b. Runtime test suite

- Location (outside the project): `C:\Users\HARISH R\ai-call-phase1-tests\`, 18 files.
- CP0: all 18 files saved and their SHA-256 recorded; re-verified unchanged before
  every checkpoint.
- Every script: database guard → BEGIN → transaction-local fixtures → checks →
  summary → ROLLBACK. A failure or a wrong check count makes psql exit with code 3.
- Evidence for CP1–CP6 and every Z postcheck: **owner-reported execution results; raw
  output not independently reviewed by Claude Code.**

### 12c. Results [Runtime tested — owner-reported]

| Checkpoint | Script | Expected | Actual | Status |
|---|---|---:|---:|---|
| CP1 Read-only structure | A_readonly.sql | 18 | 18 | Passed |
| CP2 Tenant isolation | B_tenant_isolation.sql | 62 | 62 | Passed |
| CP3 SUPER_ADMIN protection | C_super_admin.sql | 13 | 13 | Passed |
| CP4 Platform audit controls | D_platform_audit.sql | 22 | 22 | Passed |
| CP5 updated_at triggers | E_updated_at.sql | 22 | 22 | Passed |
| CP6 Notifications and login lookup | F_other.sql | 18 | 18 | Passed |
| **Total mandatory** | | **155** | **155** | **Passed** |
| Z cleanup after each checkpoint | Z_postcheck.sql | 2 | 2 | Passed every time (no fixture data, no temporary role left) |

All results above: owner-reported execution results; raw output not independently
reviewed by Claude Code.

Not run: CP6b `F3_constraints_optional.sql` (optional, not approved). CP7 (temporary
LOGIN role) was excluded.

### 12d. What was proven, and what was not

| Area | Runtime tested | Not tested |
|---|---|---|
| RLS / tenant isolation (CP2) | Each tenant sees only its own rows in all 12 tables; no context gives 0 rows; cross-tenant UPDATE affects 0 rows (9 tables); moving a row to another organization is refused (12 tables); platform audit rows are hidden | Cross-tenant INSERT tested on 4 tables only (departments, call_categories, product_services, notifications) |
| SUPER_ADMIN rules (CP3) | Organization rule both ways (EMPLOYEE only for the non-NULL side); app cannot create, promote, modify or demote a SUPER_ADMIN; invalid role_id; the bare `ai_call_platform` group cannot create one; superuser can | Other tenant roles changing between each other; the production platform LOGIN role [Requires production verification] |
| Platform audit (CP4) | Actor must equal the context user, belong to the organization and be active; tenant cannot write platform rows or system events; platform user events need an active SUPER_ADMIN; system events; malformed context; tenant cannot read platform rows; app UPDATE/DELETE/TRUNCATE refused | Append-only triggers of 008 (privileges refuse first); platform-role UPDATE/DELETE; secret-key filter `chk_audit_logs_details_no_secrets`; production platform LOGIN role [Requires production verification] |
| updated_at (CP5) | All 11 triggers: a no-op update keeps the timestamp; a real change sets it to the transaction time; created_at is unchanged | INSERT defaults; a client-supplied updated_at; updates through `ai_call_app` |
| Notifications (CP6) | Non-recipient in the same organization sees 0 and updates 0; recipient sees and marks read; title change and DELETE refused | Platform-role notification inserts |
| Login lookup (CP6) | Case-insensitive email and employee code, trimming, two organizations sharing an email, organization-code filter (case-sensitive), SUPER_ADMIN returned with hash (B-F1), SUPER_ADMIN excluded with an organization code, inactive user returned with status, '' and NULL, platform group cannot execute | Unknown identifier, whitespace-only identifier, suspended user, inactive organization, the 5-row limit, a shared employee code, one identifier matching both email and code |
| One user = one employee (OD-1) | — | `uq_employees_user_id` is not tested at runtime |

### 12e. Owner decisions (approved)

| ID | Decision |
|---|---|
| OD-1 | **Option A:** keep `UNIQUE (employees.user_id)`; one user account has at most one employee record. No change needed. |
| OD-2 | **Option C:** a defined audit retention period plus a separately controlled legal-compliance archive/deletion process. **Duration pending legal/compliance review.** No deletion path exists today; audit rows cannot be removed until a future, approved process exists. |

### 12f. Formally deferred decisions [Deferred — not implemented]

| ID | Topic | Phase | Required before production |
|---|---|---|---|
| DD-01 | System-event audit strategy (failed logins, worker events) — A-F2 | Phase 2 | Yes |
| DD-02 | Separate Super Admin login; tenant login rejects SUPER_ADMIN rows — B-F1 | Phase 2 | Yes |
| DD-03 | Blocking inactive employees at login — B-F5 | Phase 2 | Yes, if the policy is adopted |
| DD-04 | Less-privileged owner for `auth_find_login_accounts` — B-F6 | Pre-production | Yes |
| DD-05 | Align the 012/014 platform-identity checks (deferral approved earlier, decision 7) | Pre-production | Yes |
| DD-06 | Scratch databases: `REVOKE CONNECT … FROM PUBLIC` or approved removal — G-F1 | Pre-production | Yes |
| DD-07 | Backend filtering of sensitive audit data (the database check is only a partial safety net) | Phase 2 | Yes |
| DD-08a | Tenant context only from a verified token, transaction-local; pool safety — E-F1 | Phase 2 | Yes |
| DD-08b | Case-sensitive organization code at login — B-F4 | Phase 2 | No |
| DD-08c | Sessions, refresh tokens and password-reset tokens (section 8a) | Phase 2 | Yes |
| DD-08d | Organization settings (SRS §15; section 8a) | Phase 2 | Depends on scope |
| DD-08e | Positive test of the production platform LOGIN role (CP7) | Pre-production | Yes |
| DD-08f | Old review files in the project root (`existing-schema-review.sql`, `migration-review.zip`) | Owner, any time | Before the first git commit |

### 12g. Performance review [Static review — no EXPLAIN, no workload data]

No query has been measured; no finding claims a query is slow. P-01 is a potential
query-performance risk, not a confirmed slow query.

| ID | Object | Finding | Severity | Phase |
|---|---|---|---|---|
| P-01 | `auth_find_login_accounts` | The condition `LOWER(u.email)=x OR LOWER(e.employee_code)=x` uses columns from two different tables joined by a `LEFT JOIN`. This query shape may prevent efficient index-driven lookups and could lead to scans across many users and employees. In the scratch database, the function is owned by the `postgres` superuser and therefore bypasses RLS; production behavior depends on the function owner's privileges. This lookup is performed during login, so its performance and cross-tenant access behavior need particular attention. Proposed: a UNION of two indexed branches in a future migration, together with DD-02/DD-04. Needs `EXPLAIN (ANALYZE, BUFFERS)` on realistic synthetic data. | Medium | Pre-production |
| P-02 | `audit_logs` | Append-only and not partitioned; the OD-2 retention process would need large deletes. Decide on monthly partitions by created_at before volume grows. | Medium | Pre-production design |
| P-03 | `usage_logs` | High-volume append table without retention or partitioning; review together with P-02. | Low | Phase 2 |
| P-04 | Recording text search | No full-text or trigram index; add one only if the search feature needs it. | Low | Phase 2 |
| P-05 | Recording lists | List indexes are not partial on `deleted_at IS NULL`; change only if measurements justify it. | Low | Phase 2 |
| P-06 | `idx_users_organization_id` | May overlap `uq_users_org_email`; do not remove without index-usage statistics. | Info | Phase 2 |
| P-07 | notifications, recording_metadata | No organization-only index; normal access paths are covered. | Info | Phase 2 |
| P-08 | `call_recordings` | 15 indexes, so writes cost more; review usage later. | Info | Phase 2 |
| P-09 | Audit actor trigger | Per-insert lookups; measure insert throughput. | Info | Phase 2 |
| P-10 | `uq_*_id_org` keys | Extra indexes are required for same-organization foreign keys; keep them. | Info | — |
| P-11 | Future transcript tables | Likely the largest table; plan organization-leading keys and partitioning. | Info | AI phase |

### 12h. Phase 2 requirements (database-related)

Node.js/TypeScript backend with a PostgreSQL pool connecting as an `ai_call_app` LOGIN
role (never postgres, never the owner, never BYPASSRLS); a transaction helper that sets
both context values with `set_config(..., true)` from the verified JWT; JWT
authentication and role/permission enforcement (the in-organization role rules in
section 2a); organization, department and employee APIs; RustFS upload and recording
APIs with time-limited playback URLs; login per section 5c (generic error,
organization code when 2+ match, reject non-active users/organizations, dummy hash, no
hash in responses or logs); backend audit filtering (DD-07); background processing
with an approved identity (DD-01); frontend/backend integration; automated tenant and
role security tests, including concurrent requests from different tenants on a shared
connection pool.
