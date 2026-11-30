# Super Admin database readiness — consolidated status report (2026-11-29)

**Prepared offline. No database was connected to, no migration applied, no provisioning run, no grant or role change, no Script A/B execution. Every statement below is backed by repository files or evidence directories; anything not backed is marked as such.**

## 1. Status table (authoritative)

| Workstream                                | Status                                                      | Evidence / reference                                                                                                                                    |
| ----------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G0–G6 gate definitions                    | **Reconstructed — awaiting owner confirmation**             | `uuid-verification-status-report.md` §1 (discrepancy 1 still open)                                                                                      |
| G2 disposable rehearsal                   | **PASS** — 113/113 stages, validator clean                  | `evidence/g2_dump_identity/g2manual1/` (summary.json: `validator_ok: true`, `failed_stages: []`)                                                        |
| G2 real-source verification               | **PENDING**                                                 | no real-source dump exists; `m1s_auditor` still lacks SELECT on 16 tables + 13 sequences (operator-reported preflight P09/P10, output file not in repo) |
| G5 real-source verification               | **NOT STARTED — awaiting owner decision and authorization** | no Method A/B selection in repo; nothing run against a real database                                                                                    |
| G6 owner acceptance                       | **PENDING — awaiting written owner acceptance**             | `g6-owner-acceptance-record.md` §7 blank; `g6-owner-decision-request.md` unanswered                                                                     |
| Migration 018 (D7 identity helpers)       | **Disposable rehearsal only — real application pending**    | `evidence/platform_rehearsal/p20261129051809` (117 stages ok, 37/37 integration, rollback+reapply stages pass)                                          |
| Migration 019 (D9 least-privilege grants) | **Disposable rehearsal only — real application pending**    | same run (`BASE.mig018`, `BASE.mig019`, `RB.rollback018/019`, `RB.reapply018/019` in plan.json)                                                         |
| D8 platform-login provisioning            | **Disposable rehearsal only — real provisioning pending**   | same run (`D8.create`, `D8.password`, `D8.verify`, `D8.verify.check`); never run against any real environment                                           |
| Non-production deployment                 | **NOT STARTED**                                             | no deployment record, no environment evidence                                                                                                           |
| Backend platform pool identity check (G3) | Unit-tested only; runtime PostgreSQL verification pending   | `database/README.md` §5a "PostgreSQL runtime verification is still pending"                                                                             |

**Disposable rehearsal ≠ real-environment verification.** No disposable result promotes any workstream status above.

## 2. G2 — real-source schema-only verification

### 2a. What the evidence shows

- Disposable rehearsal `g2manual1` (`evidence/g2_dump_identity/g2manual1/`, verified by Claude against `summary.json`, `manifest.jsonl` and stage outputs): 113 stages passed, 0 failures, validator clean. Two dump identities on a throwaway PostgreSQL 18 instance built from migrations 001–017 + synthetic seed: `g2_dump_schema` (no BYPASSRLS) and `g2_dump_data` (direct BYPASSRLS); expired-credential role refused. 30 denial probes all refused; two consecutive schema-only dumps byte-identical, SHA-256 `987b8e0ab8f57bc15ecc20d78ba44299dc5557d3d4a58f4e54a5a19c90fb9fa8` (123,767 bytes), zero `TABLE DATA` entries, restore clean (16 tables, 0 rows); data dump via the BYPASSRLS role restored with exact row-count+hash match on 11 tables; data-dump attempt by the schema-only role refused (`row-level security`); cleanup verified (roles dropped, ACL hash equal, container removed, volumes 26→26). **Classified as disposable rehearsal evidence only.**
- Live catalog evidence `evidence/g2_real_schema_only/live_catalog/l20261129054932/` (operator-supplied, SHA-256 `b6ff2355e4b691a6a4433e5ee026766c23fd611e3d0c83f99282e0fd88c6c187`): structural catalog evidence only — 27 PASS / 3 INFO / 0 FAIL, no row data. It is **not** a schema-only dump.
- `m1s_auditor` preflight (operator-reported; output file not in the repository): Z99 FAIL — P09 no SELECT on 16 public tables, P10 no SELECT on 13 sequences. The disposable rehearsal does not change live permissions.

### 2b. Validator safety review (`database/verification/g2_real_schema_only/validate_schema_dump.mjs`)

- Reads the dump file only; its only network target is `127.0.0.1:56436`, a container **it creates in the same run** after a sentinel-database and label check. The restore target is the fixed name `clone_g2s` inside that container — it cannot restore into or modify the source database.
- Refuses to restore if the hash, archive format, header, data-free check or preflight fails; aborts if the port is already in use; removes the container afterwards and compares the Docker volume list.
- Tested on a synthetic 60-table fixture (correct dump → `complete: true`; wrong hash → stops before any restore). **Not tested against the real dump.**

### 2c. Owner instructions review

`docs/DATABASE/g2-database-owner-instructions.md` and `docs/DATABASE/g2-schema-only-operator-runbook.md` correctly describe:
`pg_dump --schema-only -Fc --no-owner --no-acl --lock-wait-timeout=10s`, no TABLE DATA expected, `Get-FileHash -Algorithm SHA256`, `pg_restore --list` TOC check, offline validator + disposable clone restore, evidence folder preserved to `evidence/g2_real_schema_only/<run id>/`. The options were proven byte-identical across two runs by the `g2manual1` rehearsal.
An owner with an already-authorized account that holds SELECT on every public table and sequence **can** perform the dump. `m1s_auditor` cannot (probe `a20261129054319`: `pg_dump --schema-only` fails with `permission denied`); the fix requires the owner to use their own privileged account — **no privilege change is authorized**.

### 2d. Exact beginner-friendly PowerShell commands for the owner (nothing below is authorized to be run by Claude)

```powershell
# 0. Prerequisites: PostgreSQL 18 client tools (pg_dump --version → 18.x), Docker Desktop running.
cd C:\Ai-call
$out = 'C:\ai-call-verify\inbox'
New-Item -ItemType Directory -Force -Path $out | Out-Null

# 1. Optional preflight (read-only; proves the account's privileges). Password typed at the prompt.
psql -X -W -h localhost -p 5432 -U YOUR_ACCOUNT -d ai_call_m1_scratch --csv `
  -v ON_ERROR_STOP=1 -v expected_user=YOUR_ACCOUNT -v expected_database=ai_call_m1_scratch `
  -f database/verification/g2_real_schema_only/preflight_privileges.sql > "$out\preflight_output.csv"
# Last row Z99 must be PASS. If FAIL: STOP — do not grant anything, do not switch accounts.

# 2. The schema-only dump. Password typed at the prompt. Changes nothing.
pg_dump -W -h localhost -p 5432 -U YOUR_ACCOUNT -d ai_call_m1_scratch --schema-only `
  -Fc --no-owner --no-acl --lock-wait-timeout=10s -f "$out\scratch_schema.dump"

# 3. Integrity + TOC check.
(Get-FileHash -Algorithm SHA256 "$out\scratch_schema.dump").Hash.ToLower()
pg_restore --list "$out\scratch_schema.dump" | Select-String 'dbname|Dumped from|TABLE DATA'
# Expect: dbname: ai_call_m1_scratch · Dumped from ... 18.x · NO TABLE DATA line.

# 4. Offline validation (Docker; never connects to any source; evidence saved to evidence\g2_real_schema_only\<run id>).
node database/verification/g2_real_schema_only/validate_schema_dump.mjs `
  --dump "$out\scratch_schema.dump" --sha256 PASTE_HASH `
  --account YOUR_ACCOUNT --operator "NAME AND ROLE" --preflight "$out\preflight_output.csv"
```

Never send a password. Send the dump in an encrypted archive, the passphrase by a different channel, the hash in a third message — or run step 4 locally and send only the evidence folder.

### 2e. Missing evidence for G2 real-source PASS

1. Owner takes the real dump with an already-authorized account (their own, or another existing account the owner names in writing).
2. Preflight Z99 PASS for that account.
3. Validator result `complete: true` under `evidence/g2_real_schema_only/<run id>/`.
4. Owner review of `comparison.json`.
   Until all four exist, **G2 real-source stays PENDING**.

## 3. G5 — real-source data verification

### 3a. Script B review (`database/verification/uuid_rehearsal/script_b_data.sql`, 41 checks)

- Grep-verified: **no** `password_hash`, `phone`, `storage_key` or `file_hash` reference anywhere in `script_b_data.sql`, `run_script_b_live.ps1` or `validate_script_b_live.mjs`; output is counts and check identifiers only.
- Wrapper `run_script_b_live.ps1`: refuses `-Database ai_call_intelligence`, runs everything in one `BEGIN READ ONLY` transaction (Script B), sets `clone_source` and stage `final`, captures counts before and after.
- Validator `validate_script_b_live.mjs`: offline, accepts only D01 PASS, all checks equal to rehearsal expectations, Z99 PASS, stage `final` on the primary, `current_user = session_user`, identical counts before/after; writes evidence with `g5_complete: false` — G5 is recorded complete only after the owner's written review.
- Failure handling: D01 BLOCKED → the wrapper/Script B stop safely without reading rows; the wrapper keeps the error text and changes nothing. Cleanup: delete `g5_live_output`.
- Tested on rehearsal output (accepted), four altered copies (rejected) and an empty fixture (rejected). **Never run against a real database.**

### 3b. Owner-facing execution instructions (Method A — aggregate-only, recommended)

Identical to `docs/DATABASE/g5-data-verification-procedure.md` §4; nothing new to execute here.
Method B (dump-and-restore) remains available only with explicit written approval of data scope, storage, encryption, retention and deletion verification (see `uuid-verification-real-source-procedure.md` §3 — the dump would contain password hashes and personal data; `users` cannot be excluded).

### 3c. G5 approval record template (to be completed by the owner)

```
G5 METHOD SELECTION AND AUTHORIZATION — ai_call_m1_scratch
Owner name: ______________   Role: ______________   Date: ______________
Channel / reference (ticket, e-mail id): ______________
Method selected (circle one):  A (aggregate-only)   /   B (dump + restore copy)
Database target: ai_call_m1_scratch   Host/port: ______________
Account to be used (existing; name it): ______________
Evidence the account already holds a DIRECT superuser or BYPASSRLS attribute: ______________
Exact SQL SHA-256 approved: database/verification/uuid_rehearsal/script_b_data.sql → ______________
Approved output location and retention: ______________
Cleanup confirmation: delete g5_live_output (and, for Method B: dump, archive, clone) after evidence is kept — agreed Y/N
Scope confirmation (Method A): counts + check identifiers only; no password hash, e-mail, phone or recording key in the output — agreed Y/N
Method B only: exact tables __ ; users included Y/N ; storage location __ ; encryption __ ; retention __ ; deletion-verification __
Owner signature: ______________
```

No authorization exists in the repository → **G5 stays NOT STARTED**.

## 4. G6 — written owner acceptance

- `g6-owner-decision-request.md` accurately states the two limitations (migration execution identities not establishable; application-stop precondition not establishable), offers ACCEPT / NOT ACCEPT, and requires name/role/date/channel/reference and before-or-after-G5 scope. Accurate; no changes needed.
- `g6-owner-acceptance-record.md` §7 remains **blank** (Decision, Scope, Name, Role, Date, Channel all `______`). Claude does not sign for the owner; silence is not acceptance.
- **No owner response exists in the repository → G6 stays PENDING.** The follow-up request is already prepared (`g6-owner-decision-request.md`); nothing further to prepare.

## 5. Migration 018 readiness (D7)

Reviewed: `database/migrations/018_platform_identity_helper.sql` (176 lines), rollback `database/rollback/rollback_018_platform_identity_helper.sql`, design D7 helper rules in the header.

**Preflight checklist (before applying to any real environment; all read-only):**

1. PostgreSQL 18 (server and client).
2. Prerequisites present: migration 012 (roles `ai_call_app`/`ai_call_platform` NOLOGIN, not superuser, no BYPASSRLS; `app_current_user_id()` exists) and 014 (`audit_logs_validate_actor` trigger present). 018 is independent of 015–017.
3. No existing object named `app_is_platform_identity` / `app_is_tenant_identity` in the target.
4. The designated platform login (if any) satisfies the D8 role configuration (§7 below) — otherwise audit writes will be refused after 018.
5. Backup taken; rollback file available.
6. Run as: a role able to CREATE FUNCTION in `public` and CREATE OR REPLACE the 014 trigger function; `psql -v ON_ERROR_STOP=1 --single-transaction -f 018_platform_identity_helper.sql`.

**Expected catalog changes (exactly):**

- `CREATE FUNCTION public.app_is_platform_identity() RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public`
- `CREATE FUNCTION public.app_is_tenant_identity()` — same signature.
- `REVOKE ALL ON FUNCTION ... FROM PUBLIC` on both; `GRANT EXECUTE` on both to `ai_call_app` and `ai_call_platform`.
- `audit_logs_validate_actor()` redefined (014 rules preserved except the superuser clause: superusers and any other non-identity role can no longer write audit rows; platform events attributed only to active SUPER_ADMINs; tenant actors must belong to the row's organization; context user must match `app.current_user_id()`). Trigger definition, ownership and the 014 REVOKE unchanged.

**Read-only post-migration verification queries:**

```sql
SELECT to_regprocedure('public.app_is_platform_identity()') IS NOT NULL AS f_platform,
       to_regprocedure('public.app_is_tenant_identity()')   IS NOT NULL AS f_tenant,
       (SELECT proacl::text FROM pg_proc WHERE oid = 'public.app_is_platform_identity()'::regprocedure),
       (SELECT proacl::text FROM pg_proc WHERE oid = 'public.app_is_tenant_identity()'::regprocedure),
       (SELECT pg_get_functiondef('public.audit_logs_validate_actor()'::regprocedure) =
               pg_read_file /* not available — use the comparison below */);
-- EXECUTE grants: PUBLIC must be absent; ai_call_app and ai_call_platform must be present:
SELECT grantee, privilege_type FROM information_schema.role_usage_grants  -- (or routine grants view)
 WHERE object_name IN ('app_is_platform_identity','app_is_tenant_identity');
-- As the platform login / app login (run as each identity):
SELECT public.app_is_platform_identity(), public.app_is_tenant_identity();  -- expect true/false and false/true
```

(Trigger-behavior spot checks live in the rehearsal integration cases — reuse `database/verification/platform_rehearsal/e2e.mjs` against a disposable clone.)

**Rollback/recovery:** `rollback_018_platform_identity_helper.sql` restores the verbatim 014 trigger function and drops the two helpers, in one transaction. Documented caveat: after rollback a superuser is again accepted as platform identity (014 behaviour). Requires nothing else to depend on the helpers (D10 platform module and D9 grants do depend on them — roll 019 back first).

**Risks and prerequisites:**

- After 018 the audit trigger rejects every caller that is neither a valid platform nor tenant identity (including superusers and the table owner). Any existing ETL/admin tooling writing audit rows will start failing.
- If a platform login exists that fails the D8 attribute checks (no direct BYPASSRLS, non-inheriting membership, membership in `ai_call_app`), it loses audit access.
- Migration-execution identity on the real database must be recorded when applied.

**Disposable rehearsal evidence:** `evidence/platform_rehearsal/p20261129051809` — 117 stages, 0 failed, validator ok; 37/37 integration cases (identity-helper behaviour, audit-trigger denials); rollback/reapply both pass.

## 6. Migration 019 readiness (D9)

Reviewed: `database/migrations/019_platform_least_privilege_grants.sql` (61 lines), rollback `rollback_019_platform_least_privilege_grants.sql`, permission matrix `docs/SECURITY/platform-endpoint-permission-matrix.md`.

**Preflight checklist:**

1. Migration 018 applied first (019 depends on it per its header; the matrix's `app_is_platform_identity()` gate is in 018).
2. Migration 012 grants to `ai_call_platform` present (019 replaces them with REVOKE ALL + column-level re-grants).
3. Confirm no endpoint of the deployed backend needs anything outside the D9 matrix (compare the running routes list against `docs/SECURITY/platform-endpoint-permission-matrix.md`).
4. Backup; rollback available; run with `--single-transaction`.

**Expected catalog changes (exactly):** `REVOKE ALL ON ALL TABLES/SEQUENCES IN SCHEMA public FROM ai_call_platform`; `GRANT USAGE ON SCHEMA public`; then column-level grants exactly as listed in the migration — identity-only SELECT on `users` and `roles` (no `password_hash`, no `phone`); `UPDATE (status, updated_at)` on `users` and `organizations`; full SELECT/INSERT/UPDATE on `subscription_plans` (plan_code immutable after insert) + sequence USAGE; SELECT + limits-only UPDATE on `organization_subscriptions`; aggregate-column SELECT on `employees`, `call_recordings` (no `storage_key`), `usage_logs`; audit SELECT without details/ip/user-agent and INSERT + sequence USAGE. No write anywhere else; `ai_call_app` untouched.

**Read-only verification queries:**

```sql
SELECT table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privs
  FROM information_schema.role_table_grants
 WHERE grantee = 'ai_call_platform' GROUP BY table_name ORDER BY table_name;
SELECT table_name, string_agg(column_name, ',' ORDER BY ordinal_position) AS cols
  FROM information_schema.column_privileges
 WHERE grantee = 'ai_call_platform' GROUP BY table_name ORDER BY table_name;
-- Expected absences: users.password_hash, users.phone, call_recordings.storage_key,
-- recording_metadata.*, notifications.*, departments.*, role_permissions.*.
SELECT has_sequence_privilege('ai_call_platform', 'audit_logs_audit_log_id_seq', 'USAGE'),
       has_sequence_privilege('ai_call_platform', 'subscription_plans_plan_id_seq', 'USAGE');
```

The `password_hash`/`phone`/`storage_key` absences are proven by `backend/tests/integration/platform-database.integration.test.ts` (per the D9 matrix header, "proven by tests/integration/platform-database.integration.test.ts" against PostgreSQL 18).

**Rollback/recovery:** `rollback_019_...` re-applies the 012 grants (wider privileges return — that is the pre-019 state). One transaction.

**Risks/prerequisites:** relies on migration 018 for the identity gate; if the deployed platform code writes a column not in the D9 list, the endpoint fails (fail-closed); plan_code immutability must match the deployed PATCH handler.

**Disposable rehearsal evidence:** same run `p20261129051809` (mig019, rollback019, reapply019 all pass).

## 7. D8 provisioning readiness

Reviewed: `database/provisioning/D8_platform_login.sql` (guards: platform*login/target_database/valid_until variables mandatory; rejects reserved names incl. `postgres`, `m1_provisioner`, group roles and app accounts; name pattern `^[a-z]a-z0-9*]{2,62}$`; expiry must be future and ≤400 days; refuses an existing role; requires `ai_call_platform`NOLOGIN group present; requires the running session to be superuser), and`D8_platform_login_verify.sql`(read-only`BEGIN READ ONLY` transaction; P01–P13 + Z99).

**Expected role attributes:** `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS INHERIT CONNECTION LIMIT 5 VALID UNTIL <future, ≤400d>`; membership in `ai_call_platform` granted `WITH INHERIT TRUE, SET FALSE`; **no membership in `ai_call_app`**; no other membership; owns nothing; no direct table/sequence privilege (privileges come only from `ai_call_platform` under D9). Password set interactively with `\password` — never in a file or command line.

**Preflight checklist:** 1. Separate written approval to create the login in the target environment (D8 is explicitly not a migration). 2. Migrations 012 (and, for verification P12, 018) applied. 3. Administrator (superuser) available. 4. Decide the new role name and the VALID UNTIL timestamp (≤400 days). 5. Runtime configuration ready to set `DB_PLATFORM_USER`/`DB_PLATFORM_PASSWORD` in the deployment secret store afterwards (never in `.env` files committed to git; the backend refuses `postgres` or a user equal to `DB_APP_USER`).

**Verification queries (read-only):** run `D8_platform_login_verify.sql` (P01–P13: login, not superuser, direct BYPASSRLS, no CREATEROLE/CREATEDB/REPLICATION, connection limit > 0, inherits `ai_call_platform` USAGE, membership INHERIT TRUE + SET FALSE, not member of `ai_call_app`, member of no other role, owns nothing, credential expiry future, 018 helpers present → Z99 PASS). Additional runtime identity check: the backend's login-identity check (`backend/src/database/login-identity.ts`) is unit-tested only; **runtime PostgreSQL verification is still pending** (README §5a).

**Secure credential setup:** interactive `\password <new_role_name>` in one psql session; store the secret only in the server's secret store / deployment environment configuration; never in Git, never printed, never e-mailed.

**Rollback/revocation:** `DROP ROLE <platform_login>;` (only after removing its sessions) — D8 never alters an existing role and the script itself has no DROP; credential rotation = new role + `\password`, then `ALTER ROLE old NOLOGIN` / drop. Rotation must be performed by the administrator; no automated path exists.

**Post-provisioning checklist:** run the verifier → Z99 PASS; confirm `app_is_platform_identity()` is TRUE as that login (018 applied); confirm the backend platform pool connects and passes the login-identity check; record the role name, expiry and the administrator identity in the provisioning record.

**Disposable rehearsal evidence:** `evidence/platform_rehearsal/p20261129051809` — D8.create, D8.password, D8.verify and D8.verify.check pass; never run against any real environment.

## 8. Super Admin integration readiness (inspection only; no code changed)

**Verified present in the codebase:**

- Separate platform authentication: dedicated routes `POST /api/platform/auth/login` (IP rate limit middleware) and `GET /api/platform/auth/me` with `authenticatePlatform` (`backend/src/routes/platform-auth.routes.ts`, `backend/src/app.ts`); separate token service with its own claims/verification (`platform-token.service.ts`); separate pool (`DB_PLATFORM_USER`, private, no fallback — `backend/src/database/connection.ts`); environment validation refuses `postgres` and requires the platform user to differ from `DB_APP_USER` (`environment.ts`).
- One login page routes by role: `/login` uses the tenant `/api/auth/login`; the client session splits `loadCurrentUser()` between `/api/auth/me` (tenant) and `/api/platform/auth/me` (SUPER_ADMIN) (`frontend/src/services/auth.ts`); platform `/me` responses are strictly parsed (`organizationId === null`, `roleCode === 'SUPER_ADMIN'`). Super Admin screens live under `frontend/src/app/(app)/super-admin/*` (8 pages).
- Tenant tokens rejected before platform requests: `H07` in the platform rehearsal e2e (`database/verification/platform_rehearsal/e2e.mjs`) shows tenant tokens get 401 on platform endpoints; server-side middleware verifies platform claims separately.
- Least-privilege database access: `withPlatformActorTransaction` + `app_is_platform_identity()` (D7) + D9 column-level grants; unauthorized column reads (`password_hash`, `phone`, `storage_key`) and any unlisted write denied at SQLSTATE 42501 and proven by `backend/tests/integration/platform-database.integration.test.ts`.
- Redis-backed rate limiting is fail-closed: `platform-rate-limiter.ts` throws `PlatformRateLimitUnavailableError` when Redis or the HMAC secret is missing → middleware maps it to `ServiceUnavailableError` (503) rather than allowing the login.
- Sapphire Blue theme tokens present in `frontend/src/app/globals.css`: `--ui-sidebar-bg: #101827`, `--ui-surface: #172B4D`, `--ui-accent: #2563EB`, `--ui-accent-secondary: #38BDF8`, `--ui-highlight: #A5B4FC`, `--ui-canvas: #0b1220`, text `#E2E8F0` family.

**Gaps identified (not modified):**

1. The 8 `super-admin/*` frontend pages are present but their data wiring was not verified page-by-page in this task; treat screens as not browser-tested.
2. `platform-settings` page exists while D9 explicitly declares editable platform settings "not implemented in this release" (no settings table) — confirm the page is read-only placeholder or wire it to the fixed-config endpoint.
3. Runtime PostgreSQL verification of the backend login-identity check is still pending (README §5a) — needs a real/scratch connection test, which is out of scope here.
4. The D8 login role does not yet exist in any real environment; the backend platform pool cannot be exercised end-to-end until D8 provisioning is approved and run.
5. **Outstanding functional features (remain unverified/not implemented):** organization creation, Company Admin account creation, subscription assignment to organizations, editable platform settings, AI-limit enforcement behaviour beyond limit editing, item-level employee/recording access (deliberately not implemented per D9 matrix §"Not implemented"), trend charts beyond the dashboard's verified endpoint(s).
6. Browser testing of the Super Admin flows: **not done**.

## 9. Consolidated next actions

**Requiring the database owner (in order):**

1. G2: perform the schema-only dump per §2d with an already-authorized account; send hash + validator evidence (or the encrypted dump + passphrase via separate channels).
2. G5: select Method A (recommended) or B in writing using the §3c template; name the account; approve scope/output/retention/cleanup.
3. G6: answer the decision request in writing (ACCEPT / NOT ACCEPT + name, role, date, channel/reference, before/after G5).
4. Approve and schedule real application of migration 018 then 019 (single-transaction, backup first), followed by D8 provisioning approval (role name + expiry decision).
5. Confirm or correct the reconstructed G0–G6 gate definitions (still an open discrepancy).

**Requiring separate user/project approval (not the DB owner):**

- Any application deployment to the non-production environment (currently NOT STARTED).
- Browser/end-to-end testing of the Super Admin UI (out of scope in this task).
- Any code change to close the gaps in §8 (not modified in this task).
- Running migrations 018/019 or D8 against the shared scratch database is itself a real-environment operation: separate approval required.

## 10. Verification record for this report

- Files inspected (exact paths): `docs/DATABASE/uuid-verification-status-report.md`, `g6-owner-acceptance-record.md`, `g6-owner-decision-request.md`, `g2-database-owner-instructions.md`, `g2-schema-only-operator-runbook.md`, `g5-data-verification-procedure.md`, `uuid-verification-real-source-procedure.md`, `database/README.md`, `database/migrations/018_platform_identity_helper.sql`, `database/migrations/019_platform_least_privilege_grants.sql`, `database/provisioning/D8_platform_login.sql`, `D8_platform_login_verify.sql`, `database/rollback/rollback_018_platform_identity_helper.sql`, `rollback_019_platform_least_privilege_grants.sql`, `database/verification/g5_real_data/run_script_b_live.ps1`, `validate_script_b_live.mjs`, `database/verification/uuid_rehearsal/script_b_data.sql`, `database/verification/g2_real_schema_only/validate_schema_dump.mjs` (reviewed via repo docs and prior run evidence; code paths above), `docs/SECURITY/platform-endpoint-permission-matrix.md`, backend `platform-auth.routes.ts`, `platform-authentication.middleware.ts`, `platform-token.service.ts`, `platform-rate-limiter.ts`, `platform-auth.service.ts`, `platform.controller.ts` (definitions), `connection.ts`, `environment.ts`, `login-identity.ts` (references), frontend `services/auth.ts`, `app/login/page.tsx`, `app/globals.css`, `app/(app)/super-admin/*`, `evidence/g2_dump_identity/g2manual1/summary.json` + stage outputs, `evidence/platform_rehearsal/p20261129051809/summary.json` + plan.json, `evidence/uuid_rehearsal/r20261129050914` (referenced), `evidence/g2_real_schema_only/live_catalog/l20261129054932` (referenced, hash recorded), `evidence/g2_auditor_probe/a20261129054319` (referenced).
- All SHA-256 values quoted are copied verbatim from the referenced evidence files; none recomputed or reconstructed.
- `git diff --check`: no whitespace errors; pre-existing LF→CRLF warnings on previously modified files (reported in the prior session, unchanged).
- No database connection, no mutation, no role/grant/RLS change, no Script A/B run, no migration applied, no D8 provisioning run, no code modified, no `.env` touched, nothing staged/committed/pushed.
