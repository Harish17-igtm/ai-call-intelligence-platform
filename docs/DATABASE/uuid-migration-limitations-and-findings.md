# Migrations 015–017: historical limitations and rehearsal findings

Gate **G6 is PENDING**: nothing below becomes accepted until the owner says so in writing.

## What is and is not known about the shared scratch database (`ai_call_m1_scratch`)

* **Is the schema post-017-shaped?** Yes, by the read-only observations supplied earlier (UUID primary keys, `legacy_*` columns, the expected triggers). That is *structural resemblance*, not proof of execution.
* **Is execution history available?** No. There is no migration history table (`database/README.md` §5 lists one as "to be approved"), and no transcript, log or backup metadata was found in the repository.
* **Can the application stop before migration 017 be proven?** No. The header of 017 requires it; nothing records it. It cannot be reconstructed from the current schema and stays an accepted historical limitation.
* **Migrations 015–017 are not committed to Git** (untracked at the time of this work). They are the files that were executed or are to be executed; their SHA-256 values are recorded in every rehearsal manifest.

## Why the three sync trigger functions belong to `postgres` — new evidence

`employees_protect_uuid`, `employees_sync_manager_link` and `call_recordings_sync_employee_link` are created by 017 (through `sync_post_cutover.sql`), so they are owned by whoever executed 017.
The rehearsal found that **migration 016, run as the documented non-superuser table owner (`m1s_migrator`), fails**: it lifts `FORCE ROW LEVEL SECURITY` only on `employees` and `call_recordings`, but its last two validation checks read
`users` and `departments`, which stay forced, so the owner sees no rows and reports 8 and 9 false violations (`016 VALIDATION FAILED`, nothing changed). Run by the instance's own superuser, 016 and 017 both succeed,
and the resulting ownership is **exactly** what was observed in the shared scratch database: the three functions owned by `postgres`, the tables and `set_updated_at()` owned by `m1s_migrator`, RLS and FORCE restored.

So the likely explanation is that 016/017 were executed by a superuser (the only supported way to complete 016 in this role design). This is **consistent with, but not proof of**, what happened in the shared scratch database.
Migration 016 was not edited (the repository rule is never to edit an applied migration); the defect is documented here and in the rehearsal evidence.

## Does the ownership affect normal trigger execution?

No. Trigger functions run with the rights of the user whose statement fired the trigger (they are `SECURITY INVOKER` with a fixed `search_path`); the caller needs no EXECUTE on them, and a superuser owner gives them no extra power at run time.
The rehearsal confirmed that INSERT/UPDATE on `employees` and `call_recordings` behave identically (the negative-test matrix exercises the triggers' refusals in 99 cases).

## Rollback limitation (accurate statement)

`database/uuid_migration/rollback_017.sql` drops the three functions. Its gate accepts any role holding the privileges of the table owner, but only the function **owner** or a superuser may drop them.
Run as `m1s_migrator` it fails with "must be owner of function" and — under `--single-transaction` and `ON_ERROR_STOP` — rolls back completely (no partial state). A real rollback therefore needs an explicitly authorized, named and time-limited executor that can drop the functions.
A rollback must also be rehearsed first on a disposable copy (the harness already shows the execution environment).

## Is any corrective action needed?

No. There is no functional or security defect: no ownership change and no migration 018 for this purpose. (Migrations 018 and 019 in this repository are for the platform identity and grants, not for this.) If rollback of 017 ever becomes a real requirement, ownership can be aligned then through a separately approved change.

## Other findings

* `database/uuid_migration/verify_state.sql`: the check "duplicate employee codes" groups by code globally, while codes are unique per organization by design (the seed deliberately reuses `UT-A-003` in two organizations), so it reports 1 for each test organization. Cosmetic.
* Observed PostgreSQL 18.7 behavior that the verification scripts rely on is recorded in `evidence/uuid_rehearsal/r20261129050914` (probe stages `DUMP.toc_check`, `0c.*`, `34b.*`).
