# G2 — Authorization request: read-only dump identity for the real source

**Status: BLOCKED — awaiting the owner's explicit written authorization.** The identities were proven on a disposable instance only (section 2a).
No role, grant, credential, connection or dump exists for the real source. This request must be answered before any of it is created.

Owner decision recorded: source `ai_call_m1_scratch`, schema-only, existing account only. Execution steps for the authorized operator: `g2-schema-only-operator-runbook.md` (G2 stays BLOCKED until the operator runs it and the checks pass).

## 1. Decisions the owner must make

| # | Decision | Options |
|---|---|---|
| D-1 | Who takes the dump | (a) the data owner personally, with their own account (nothing is created); (b) a temporary dedicated identity, created by a named administrator |
| D-2 | Dump scope | **Schema-only** (no rows; enough for catalog checks) or **schema + data** (needed for the data checks D00–D43) |
| D-3 | Source database | Exactly one name (candidate: `ai_call_m1_scratch`). `ai_call_intelligence` (production) is not proposed. |
| D-4 | Identity creator | A named administrator account. This prompt does not authorize `postgres` or `m1_provisioner`; if the owner names one, that is the owner's own decision and must be written down. |

## 2. Proposed identity (only if D-1 = b)

| Property | Schema-only dump | Schema + data dump |
|---|---|---|
| Role name | `m1s_verify_dump` (proposal) | `m1s_verify_dump` (proposal) |
| Attributes | LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION | same, plus **BYPASSRLS set directly** (only a superuser can grant it) |
| Lifetime | `VALID UNTIL` now + 4 hours, `CONNECTION LIMIT 1` | same |
| Membership | none | none |
| CONNECT | the source database only | the source database only |
| Schema | USAGE on `public` | USAGE on `public` |
| Tables | SELECT on every application table (needed for `pg_dump`'s ACCESS SHARE locks) | SELECT on every application table |
| Sequences | SELECT on every sequence | SELECT on every sequence |
| Writes / DDL / ownership | none | none |
| Password | typed at the prompt, never in a file, a command line or a log | same |

Why not `pg_read_all_data`: it grants SELECT on every table and sequence of every schema in the cluster, which is broader than the verification needs, and it does **not** bypass row-level security, so it would still fail on the `FORCE ROW LEVEL SECURITY` tables. Explicit grants are narrower and auditable.
Sensitive data: `pg_dump` cannot exclude single columns. `users` (including `password_hash`) cannot be excluded because other tables reference it. The data dump is therefore a secret (see section 6). The schema-only option avoids this and is recommended unless the data checks are required.
Row-level security: with BYPASSRLS and `row_security=off` (the default, never `--enable-row-security`) the dump is complete or fails; it can never be silently filtered.

## 2a. Disposable-instance proof (executed; no real source was touched)

Run `g20261129052410` (`evidence/g2_dump_identity/g20261129052410`, script `database/verification/g2_dump_identity/run.mjs`): 113 stages, manifest validator ok, no failed stage. Server PostgreSQL 18.7 (container, image `postgres:18`), clients 18.6. Baseline: migrations 001–017 plus the synthetic seed (16 tables, 13 sequences, as the shared scratch database is shaped; 018/019 not applied). Two earlier runs (`…052300`, `…052338`) failed because of defects in the test script itself and are marked SUPERSEDED.

| Requirement | Observed result |
|---|---|
| Schema-only dump works **without** BYPASSRLS | Yes: identity `g2_dump_schema` (NOBYPASSRLS) produced a schema-only dump; 0 `TABLE DATA` entries; restored into a new database with all 16 tables and 0 rows. Two dumps gave an identical table of contents (SHA-256 of the normalized list `1d7741a6…51bb`, 191 entries). |
| A data dump with the non-bypass identity | **Refused**, as designed: `query would be affected by row-level security policy for table "audit_logs"`, exit 1. Note: `pg_dump` leaves a partial file behind on that failure (`refused.dump`, 132,489 bytes in the test); delete it. |
| Schema + data dump (separately) | Yes, with identity `g2_dump_data` (BYPASSRLS set directly): `TABLE DATA` entries = exactly the 11 included tables, none of the 5 excluded. Restored in the three sections into a new database: row count and a content hash (MD5 of all rows) of all 11 tables equal the source; the 5 excluded tables are empty. The identity sees every row (`row_security_active` false on the 5 key tables; 10 of 10 employees visible). The non-bypass identity has it true on all 5. |
| INSERT, UPDATE, DELETE, TRUNCATE, CREATE, ALTER, DROP denied | 15 statements × 2 identities = 30 attempts, all refused with a permission error (insert, update, delete, truncate, create table, create temp table, create schema, alter table, drop table, drop function, create role, alter own role, `SET ROLE postgres`, `COPY … TO PROGRAM`, drop database). Row counts and content hashes of all 16 tables were identical before and after. |
| Effective privileges | Per identity, 25 properties checked: SELECT on 16 of 16 tables and 13 of 13 sequences; **no** write on any table, column or sequence; USAGE but no CREATE on `public`; no CREATE, TEMP on the database; CONNECT on the source; not superuser, no CREATEDB, CREATEROLE or REPLICATION; BYPASSRLS only on the data identity; owns 0 objects; member of 0 roles, 0 members; connection limit 1; expiry set within 5 hours. |
| Expired credential | A role with `VALID UNTIL` in the past was refused (`password authentication failed`). |
| Cleanup | `DROP OWNED BY … ; DROP ROLE …` left no role and no dangling dependency, and the ACLs of all tables, sequences, the schema and the database were byte-identical to the state before the identities existed. |
| Integrity evidence | SHA-256 of each dump is in the run's `summary.json` (data dump `96744d03…9bdc`, 133,504 bytes). The dump files themselves are not kept in the repository. |

**Privilege changes required by the proof: none.** The grants in section 2 are sufficient and nothing more is needed (including sequence SELECT only, not USAGE).

**Findings the owner should know:**
1. **CONNECT on other databases comes from PUBLIC.** Both identities could connect to the other 4 databases of the test instance. None of that is a direct grant (0 direct) and the identities have no table privileges there, but it cannot be removed at role level; only revoking PUBLIC's CONNECT on those databases (a change to them, not proposed here) or a `pg_hba.conf` rule for the identity would. In the real cluster this depends on its own PUBLIC grants, which have not been inspected.
2. **Not tested:** the connection limit being enforced against a second concurrent connection (only that the limit is set to 1); dumping against the real source's size, locks and live write traffic; PostgreSQL minor-version differences (clients 18.6 vs server 18.7 worked).
3. **The creating account:** inside the test instance the container's own administrator created the roles (necessarily). Creating a BYPASSRLS role needs a superuser; creating the schema-only identity needs only CREATEROLE. Who does this on the real source is decision D-4.
4. **Schema-only is enough for the catalog checks only.** The data checks D00–D43 need the data dump.

## 3. Exact commands that would be executed (after approval)

1. Administrator, connected to the approved source database only (creates the identity; password set separately with `\password`):
   `CREATE ROLE m1s_verify_dump LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION [BYPASSRLS] CONNECTION LIMIT 1 VALID UNTIL '<now+4h>';`
   `GRANT CONNECT ON DATABASE <source> TO m1s_verify_dump;  GRANT USAGE ON SCHEMA public TO m1s_verify_dump;`
   `GRANT SELECT ON ALL TABLES IN SCHEMA public TO m1s_verify_dump;  GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO m1s_verify_dump;`
2. Effective-privilege proof, as the new role: attributes, memberships, `has_*_privilege` matrix, and one attempted INSERT, UPDATE, DELETE, CREATE TABLE and ALTER, each inside a rolled-back transaction (expected: all denied).
3. Source preflight (before and after the dump), then the dump exactly as in `uuid-verification-real-source-procedure.md` §3 (`pg_dump -Fc --no-owner --no-acl`, never `--enable-row-security`; schema-only adds `--schema-only`).
4. SHA-256 and `pg_restore --list` of the dump.

## 4. Risks
- The creator account performs a privilege change on the source (the CREATE ROLE / GRANT statements). This is the action being authorized.
- A BYPASSRLS role can read every tenant's rows; the 4-hour expiry, single connection and removal after use limit that exposure.
- The dump is a copy of tenant data and password hashes.

## 5. Cleanup plan
Drop the role and revoke its grants as soon as the dump and its integrity evidence exist (`REVOKE ... ; DROP ROLE m1s_verify_dump;`), confirm with a catalog query that the role and its grants are gone, and record the result. If the drop fails, the expiry has still disabled the login.

## 6. Dump handling
Stored outside the repository and outside any synced folder, on an encrypted disk; restored only into a new disposable instance; deleted after verification (its SHA-256 is kept); never printed or attached.

## 7. Owner response (to be completed by the owner — not by Claude)

- D-1: ______  D-2: ______  D-3: ______  D-4: ______
- Approved by (name): ______  Date: ______  Reference: ______
