# G2 — Schema-only dump of `ai_call_m1_scratch`: runbook for the authorized database owner

**Status: G2 BLOCKED.** This runbook is prepared offline. Nothing in it has been run against `ai_call_m1_scratch`. It is not known whether `m1s_auditor` exists, is active, or holds SELECT on the tables; step 2 is what establishes that.
Authorized scope (owner's instruction): source `ai_call_m1_scratch`, **schema-only**, an **existing** account only, no new login or role, no grants, no BYPASSRLS, no `postgres` / `m1_provisioner`.

## 0. What you need
| Item | Requirement |
|---|---|
| PostgreSQL client tools | **Version 18** (`pg_dump`, `psql`; tested 18.6 against a 18.7 server). `pg_dump` older than the server's major version refuses to run. Check: `pg_dump --version`. |
| Connection parameters | `<HOST>`, `<PORT>` of the instance holding `ai_call_m1_scratch` (the repo docs use `localhost` and `5432`); account `<ACCOUNT>` (the intended one is `m1s_auditor`); database `ai_call_m1_scratch`. SSL mode per your own policy. |
| Password | Typed at the prompt (`-W`). Never in a command line, an environment variable, a script or a chat message. |
| Output folder | Outside the repository and outside any synced or shared folder, e.g. `C:\ai-call-verify\inbox\`. |

## 1. Rules
Do **not** use `--enable-row-security`, `--data-only`, or any option that adds table data. Do not run the account's session with `SET ROLE`. If any step fails, stop and report the exact message; do not switch account or change a privilege to get past it.

## 2. Pre-dump check (read-only; proves the account's existing privileges)
```
psql -X -W -h <HOST> -p <PORT> -U <ACCOUNT> -d ai_call_m1_scratch --csv -v ON_ERROR_STOP=1 -v expected_user=<ACCOUNT> -v expected_database=ai_call_m1_scratch -f database/verification/g2_real_schema_only/preflight_privileges.sql > preflight_output.csv
```
It reads catalogs only. It checks: right database and account, PostgreSQL 18, not superuser, no BYPASSRLS/CREATEDB/CREATEROLE/REPLICATION, no memberships, owns nothing, **SELECT on every public table and sequence** (what `pg_dump` needs, even schema-only), no write privilege, no CREATE. The last row `Z99` must be `PASS`.
Tested on a synthetic fixture only: an account with SELECT on everything gives Z99 PASS, an account lacking SELECT gives FAIL on P09/P10.
**If Z99 is FAIL, or the login is refused (unknown role, expired credential, connection limit), stop and send `preflight_output.csv` or the exact message.** The fix would be a privilege change, which is not authorized by this task and needs a separate decision.

## 3. The dump (exact command)
```
pg_dump -W -h <HOST> -p <PORT> -U <ACCOUNT> -d ai_call_m1_scratch --schema-only -Fc --no-owner --no-acl --lock-wait-timeout=10s -f C:\ai-call-verify\inbox\scratch_schema.dump
```
`--no-owner --no-acl` only affect restore commands; the archive still lists each object's owner, which is what the ownership comparison uses. The same options and the same account class were proven on the disposable instance (`evidence/g2_dump_identity/g20261129052410`). `pg_dump` takes ACCESS SHARE locks on the tables briefly (no data is read, nothing is changed); `--lock-wait-timeout=10s` makes it fail rather than wait if something holds an exclusive lock. On failure it can leave a partial file: delete it and report the error.

## 4. Integrity values (on the machine that took the dump)
PowerShell: `Get-FileHash -Algorithm SHA256 C:\ai-call-verify\inbox\scratch_schema.dump`   (Git Bash: `sha256sum scratch_schema.dump`)
Also: `pg_restore --list C:\ai-call-verify\inbox\scratch_schema.dump > toc.txt`. Expected: exit 0, header `dbname: ai_call_m1_scratch`, `Dumped from database version: 18.x`, and **no** line containing `TABLE DATA`.

## 5. Transferring the dump without exposing credentials
1. The dump holds no row data, but it does hold function bodies, policy text and role names: treat it as confidential.
2. Put it in an encrypted archive before it leaves the machine (for example 7-Zip with AES-256 and encrypted file names, or `age`/GPG). Send the **archive**, and the **passphrase through a different channel** (a call or a separate secure message, never the same thread).
3. Send the SHA-256 of the **inner** dump file (step 4) in a separate message from the archive. Never send the database password, the archive passphrase, or a connection string.
4. Never commit the dump or the archive; never attach it to a ticket. After validation the recipient deletes the dump and archive and keeps only the SHA-256.
5. Alternative with no transfer at all: run the validator (step 6) on the operator's own machine, which needs only Docker and the PostgreSQL 18 client, and send back the evidence folder (it contains no dump and no password).

## 6. Validation and disposable restore (offline; never connects to any source)
```
node database/verification/g2_real_schema_only/validate_schema_dump.mjs --dump <path to scratch_schema.dump> --sha256 <hash from step 4> --preflight <preflight_output.csv>
```
It: (1) checks the file exists, its SHA-256 equals the reported value and it is a custom-format archive; (2) reads the table of contents: expected database, PostgreSQL 18, zero data entries, object counts by type; (3) starts a **new** Docker container created by the run (label and sentinel verified, loopback port only, nothing in it persists) and restores into a new database there, never into the source; (4) checks restored counts equal the archive contents and the restored database holds **0 rows**; (5) compares the archive's object list (type, schema, name, owner) with the reference list of the rehearsal baseline; (6) removes the container and checks the Docker volume list is unchanged. Evidence goes to `evidence/g2_real_schema_only/<run id>/` (no dump, no password). Exit 0 and `complete: true` mean the **integrity** checks passed; they say nothing about whether the schema is "correct".
The validator refuses to restore anything if the hash, the archive format, the header, the data-free check or the preflight fails.

Tested only against a synthetic 60-table fixture: a correct dump gives `complete: true`; a wrong SHA-256 stops before any restore. Not tested against the real dump.

## 7. Reading the comparison
`comparison.json` lists objects only in the real dump and only in the reference. The reference is the schema after migrations 001–017 on the disposable rehearsal (no 018/019). Differences are findings for a human, not automatic failures: expected candidates are the owner of the three sync trigger functions (`postgres` in the rehearsal, matching the earlier observation) and anything applied by hand outside the migrations. An object owned differently, or missing, is reported with its exact name.

## 8. What this does and does not give
It gives G2 evidence that a read-only account produced an intact, data-free schema archive of the real source, plus a structural comparison. It does **not** establish who ran migrations 015–017 or whether the application was stopped (see `uuid-migration-limitations-and-findings.md`), and G5 (data checks) needs the separate schema-plus-data decision. G2 may be called complete only after step 2 is PASS, steps 3–4 succeeded and step 6 reports `complete: true`.

## 9. Outcome of the real preflight and the approved-privilege alternatives (added after the operator's report)
The operator reported `Z99 FAIL — 2 failing`: P09 (no SELECT on 16 public tables) and P10 (no SELECT on 13 sequences). Everything else passed (account, PostgreSQL 18.6, no superuser/BYPASSRLS, no memberships, owns nothing, no write or create privilege). Per this runbook nothing was changed and no dump was taken.

**Disposable proof (run `a20261129054319`, `evidence/g2_auditor_probe/`, 49 stages, validator ok):** a role built like that account (CONNECT only, no table or sequence privilege) on the 001–017 baseline:
- `pg_dump --schema-only` **fails**: `permission denied for table organizations` (the `LOCK TABLE` of every table). So **no account without SELECT on all tables can produce even a schema-only dump**; this is how `pg_dump` works, not something to configure around.
- The **catalog-only Script A** (`script_a_catalog.sql`, scope `live`) **runs to completion** for the same role: 30 checks, 27 PASS, 3 INFO, `Z99 PASS`, no table row read (`SELECT count(*) FROM employees` is refused). Row counts and content hashes unchanged.
- Cleanup left ACLs identical to before.

**Options that need no new login and no grant**, in order of preference:
1. **Catalog-only verification as `m1s_auditor` (needs no further privilege).** Generate the exact command with `node database/verification/g2_real_schema_only/print_script_a_live_command.mjs`, run it from the repository root (password typed at the prompt), and send `script_a_live_output.csv` (checks only, no row data). It verifies the real catalog against the rehearsal's expectations (columns, constraints, triggers, functions, ownership, RLS/FORCE, grants). It does **not** produce a restorable dump.
2. **The data owner dumps schema-only with their own account** (D-1 option a) and the dump is validated with `validate_schema_dump.mjs` as in sections 4–6.
3. **A different already-existing account that already has SELECT on every table and sequence and is not elevated** — only if the owner names it in writing. Not chosen by Claude. The repo docs list `m1s_migrator` (owns the tables, so it has SELECT, but it also holds full DDL rights and is the migration identity), `m1s_app` and `m1s_tester` (runtime accounts with write access): none is a read-only account, so this is the owner's risk decision, not a technical default.

**Not authorized and not proposed:** granting SELECT to `m1s_auditor`, creating a login, using `postgres` or `m1_provisioner`.
G2 (a restorable schema-only dump) stays BLOCKED until option 2 or 3 is chosen; option 1 can proceed now and gives the structural evidence.
