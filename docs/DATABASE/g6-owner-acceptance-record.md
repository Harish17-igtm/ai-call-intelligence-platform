# G6 — Owner acceptance record: historical limitations of migrations 015–017

**Status: PENDING.** This record is unsigned. Claude does not sign for the owner, and silence is not acceptance.
Related gates: **G2 real-source verification is PENDING** (no real-source dump exists; the disposable identity/dump rehearsal `evidence/g2_dump_identity/g2manual1` passed but is not real-source evidence) and **G5 is not started** (no data verification). See section 3.

> Update 2026-11-29: the disposable G2 identity/dump rehearsal `g2manual1` passed (113/113 stages, zero failures, validator clean). It proves the dump procedure and the proposed identities on a throwaway PostgreSQL instance only. It does **not** change the live `m1s_auditor` privileges, does not produce a real-source dump, and is **not** owner acceptance.

## 1. Facts established by evidence

### 1a. Disposable rehearsal (not the real database)
- The rehearsal harness passed 99 of 99 cases on a disposable PostgreSQL 18.7 instance (`evidence/uuid_rehearsal/r20261129050914`; earlier runs are marked INVALID or SUPERSEDED).
- Migration 016 as written fails for the documented non-superuser owner and succeeds when run by a superuser; 017 then produces exactly the ownership seen in the shared scratch database (three sync trigger functions owned by `postgres`).
- The trigger functions are SECURITY INVOKER with a fixed `search_path`; the ownership gives no extra power at run time.
- Migration SHA-256 values are recorded in every rehearsal manifest.

### 1b. Live catalog-only verification of `ai_call_m1_scratch` (operator-supplied)
Evidence: `evidence/g2_real_schema_only/live_catalog/l20261129054932/` (`script_a_live_output.csv`, SHA-256 `b6ff2355e4b691a6a4433e5ee026766c23fd611e3d0c83f99282e0fd88c6c187`, and `summary.json`; the hash was re-checked against the file).
How it was produced: the database operator ran Script A (`script_a_catalog.sql`, scope `live`, via `run_script_a_live.ps1`) as the existing account **`m1s_auditor`** against **`ai_call_m1_scratch`**, PostgreSQL **18.6**. Claude did not connect to the database; Claude read the operator's output file and compared every check with the rehearsal's expectations.
Result: **30 checks: 27 PASS, 3 INFO, 0 FAIL, no BLOCKED; `Z99` PASS; 0 mismatches** against the expected post-017 design. It reads catalogs only, no table rows.
Structural findings (each is a PASS check in the output):
- All 12 tenant tables exist with row-level security enabled and forced (C01–C03); no other public table with `organization_id` lacks it (C04).
- All 26 expected RLS policies match in command, mode, roles and USING expression, with no extra policy on the tenant tables (C05–C06).
- The expected keys, foreign keys and the 21 CHECK constraints exist and are validated; no unexpected constraint on `employees` or `call_recordings`; nothing is NOT VALID or NOT ENFORCED (C07–C12).
- All 24 expected indexes exist, are valid, and have the expected keys; no unexpected or invalid index (C13–C15).
- The UUID/BIGINT column structure matches (type, NOT NULL, identity, defaults) and no pre-cutover `*_uuid` column remains (C16–C17).
- Exactly one identity sequence exists on `employees` (`legacy_employee_id`), and the application and platform groups hold USAGE on it (C18–C19).
- The five expected triggers and four trigger functions match (enabled, timing, events, columns, WHEN, SECURITY INVOKER, language) and no unexpected trigger exists (C20–C22).
- The function bodies equal the repository source by MD5 (C23).
- The three sync functions have owner-only EXECUTE (no PUBLIC, no other grantee) and `set_updated_at()` keeps its default ACL (C24–C25).

### 1c. Ownership observed on the live database (INFO checks C26–C27)
- The three sync trigger functions (`employees_protect_uuid`, `employees_sync_manager_link`, `call_recordings_sync_employee_link`) are owned by **`postgres`**.
- The `employees` and `call_recordings` tables are owned by **`m1s_migrator`**.
- The disposable rehearsal produced exactly this arrangement when migrations 016 and 017 were run by a superuser. That is **consistent with, but does not prove,** who ran migrations 015–017 historically.

## 2. Facts that remain unknown (cannot be established retrospectively)
1. **Historical migration execution identities** cannot be independently established: the current owners are consistent with a superuser having run 016/017, but nothing records who did.
2. **Whether the application was stopped** during the historical migration window cannot be independently established (the 017 header requires it; nothing records it).
3. **G6 requires explicit written acceptance by the owner** of these two limitations. No such acceptance exists.

## 3. Status of the related gates (unchanged by the evidence above)
- **G2 real-source verification is PENDING.** The disposable identity/dump rehearsal `g2manual1` PASSED (procedure proven on a throwaway instance), but **no real-source schema-only dump has been produced**. Live catalog-only structural verification passed (section 1b) as structural evidence only — it is not a schema-only dump. The operator reported that the preflight they ran as `m1s_auditor` failed P09 (no SELECT on 16 public tables) and P10 (no SELECT on 13 public sequences) (operator-reported: the preflight output file was not provided to Claude and is not in the repository), and `pg_dump` takes a lock on every table, which needs that SELECT; a disposable probe confirmed `pg_dump --schema-only` fails for an account without it (`evidence/g2_auditor_probe/a20261129054319`). A restorable dump needs the database owner to use an already-authorized account (Fix 2 in `g2-schema-only-operator-runbook.md`) or another separately approved route. No privilege change has been authorized or made.
- **G5 is NOT STARTED** — awaiting explicit owner decision and authorization. The disposable G2 rehearsal is not G5 evidence. Data verification is outstanding and must follow its separately approved procedure. Script A is **not** a substitute for a restorable schema dump or for data verification.

## 4. Security and operational implications
- No functional or security defect was found; no ownership change is needed.
- Rolling back 017 needs a named, time-limited executor able to drop the functions (it fails safely and completely for `m1s_migrator`).
- Writes made during a missed application stop could not be detected afterwards.

## 5. Limitations that will remain permanently documented
`docs/DATABASE/uuid-migration-limitations-and-findings.md`, plus the "What stays unverifiable" section of `uuid-verification-real-source-procedure.md`.

## 6. Decision requested from the owner
Does the owner accept the limitations in section 2 (items 1 and 2) as permanent and documented? State whether the acceptance is given **before** or **after** G5; acceptance given before G5 covers only the facts above and must be reconfirmed if G5 finds anything new.
Only the database owner can make this decision. Nothing in this document is an approval.

## 7. Acceptance (to be completed by the owner — PENDING)
- Decision: ACCEPTED / NOT ACCEPTED   Scope: before G5 / after G5
- Name: ______  Role: ______  Date: ______  Channel and reference (ticket, e-mail id): ______
