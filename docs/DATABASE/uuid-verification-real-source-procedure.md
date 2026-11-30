# UUID/BIGINT verification of the REAL source (gates G2 and G5) — prepared procedure

**Status: G2 — PENDING OWNER ACTION; G5 NOT STARTED.** The real-source schema-only dump has not yet been executed. The procedure is prepared and
the disposable rehearsal has been validated (`evidence/g2_dump_identity/g2manual1`), but disposable evidence does not complete real-source G2.
No dump identity exists and none may be created without a separate written approval. Nothing in this document has been run against
`ai_call_m1_scratch` or `ai_call_intelligence`. The scripts and the harness were proven only on the disposable rehearsal instance
(`evidence/uuid_rehearsal/r20261129050914`).

## 1. Why a dump identity is needed (and why nothing weaker works)

Tenant tables have `FORCE ROW LEVEL SECURITY`, which binds even their owner. A role that is not a superuser and has no `BYPASSRLS`
sees only the rows of the tenant context it sets; `pg_dump` (which runs with `row_security = off`) then **fails** instead of dumping
filtered rows. `--enable-row-security` must never be used: it silently dumps only the rows the role may see (an incomplete dump
with no error). `BYPASSRLS` alone is not enough: ordinary privileges still apply first, so the role also needs SELECT.
`m1s_app`, `m1s_auditor`, `m1s_migrator`, `m1s_tester` and `m1s_lookup_owner` therefore cannot produce a complete dump; `postgres` and
`m1_provisioner` are prohibited as shortcuts.

## 2. Least-privilege dump identity (specification only — do not create without approval)

| Property | Value |
|---|---|
| Login | LOGIN, NOSUPERUSER, NOCREATEROLE, NOCREATEDB, NOREPLICATION, **BYPASSRLS set directly** |
| Lifetime | `VALID UNTIL` a few hours, `CONNECTION LIMIT 1`, dropped after use |
| Membership | none (not `ai_call_app`, not `ai_call_platform`, not `m1s_migrator`) |
| Database | CONNECT on the source database only |
| Schema | USAGE on `public` |
| Tables | SELECT on **every** application table (`pg_dump` takes `ACCESS SHARE` locks on all dumped tables, which needs SELECT) |
| Sequences | SELECT (or USAGE) on every sequence (PG 18 `pg_dump` reads sequence state) |
| Writes | none |
| Network | localhost only; password typed at the prompt, never stored in a file or command line |

Who creates it: an administrator who may grant BYPASSRLS (only a superuser can create such a role). That administrator action is itself a
privilege change and needs its own approval. Alternative (also the owner's decision): the data owner takes the dump personally.

## 3. Procedure (G5, after G2 is approved)

1. **Source preflight** (read-only, as the dump identity), before and after the dump — both outputs saved:
   `row_security_active()` must be `false` for `employees`, `call_recordings`, `organizations`, `users`, `departments`
   (proves the identity sees every row), plus the five counts. Before and after counts must be equal (otherwise the application was writing:
   stop it or dump again).
2. **Dump** (single consistent snapshot, never `--enable-row-security`), excluding only the data of the five leaf tables the checks do not need:
   `pg_dump -Fc --no-owner --no-acl --lock-wait-timeout=10s --exclude-table-data=public.audit_logs --exclude-table-data=public.notifications --exclude-table-data=public.usage_logs --exclude-table-data=public.recording_metadata --exclude-table-data=public.organization_subscriptions -f <protected path>`.
   Record the SHA-256 and `pg_restore --list` (expected: exactly the 11 `TABLE DATA` entries observed in rehearsal and none for the five excluded tables).
3. **Restore into a NEW disposable instance** (never into the cluster of the source), in three sections, checking every exit code:
   pre-data → Script B at stage `data-only` (RLS flags are not yet applied) → data → post-data. Observed on PostgreSQL 18.7:
   `ENABLE ROW SECURITY`, policies, triggers, indexes and foreign keys are post-data; the `FORCE` flag is in pre-data (enabled 0/5, forced 5/5 at the data-only stage).
   Because constraints are applied last, duplicates or orphans in the source are **visible to the checks** instead of aborting the restore.
4. **Checks**: Script A on the live source as `m1s_auditor` (catalog only, no row access, scope `live`) and on the clone (scope `clone`); Script B on the clone at stage `data-only` and `final`,
   with the source counts from step 1 as `src_*`, `clone_source`, and `dump_sha256` (the SHA-256 of the dump).
5. **Evidence**: the harness manifest (`stages`, hash chain, per-check comparison). Readiness may be claimed only if the manifest validator accepts it and every mandatory check is PASS.
6. **Cleanup**: remove the container and its volume by exact name and label, delete the dump after the restore is verified (keep its SHA-256), drop the temporary dump identity (separately approved), confirm the Docker volume list is unchanged.

Sensitive data: the dump contains tenant data and password hashes (`users` cannot be excluded: it is referenced by foreign keys). Treat the dump and the clone as secrets, store them outside the repository and any synced folder on an encrypted disk, and never print them.

## 4. What stays unverifiable

The identity-provisioning step, the source-side counts and the link between the dump and the live source (database OID and postmaster start time, recorded by the preflight) are
**operator-supplied evidence**, not something the SQL scripts can prove. Migration execution history and the application stop before migration 017 cannot be reconstructed from the schema (see `uuid-migration-limitations-and-findings.md`).
