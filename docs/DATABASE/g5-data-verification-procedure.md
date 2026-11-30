# G5 — Real-source data verification: requirements, methods and approvals

**Status: NOT STARTED — awaiting explicit owner decision and authorization.** Nothing in this document has been run against any real database. G5 cannot be replaced by catalog checks (Script A), synthetic data, rehearsal results or assumptions from the migration scripts. The disposable G2 dump-identity rehearsal `evidence/g2_dump_identity/g2manual1` (PASS) is not G5 evidence: it touched no real source and produced no real data verification.

## 1. What must be verified (authority: `script_b_data.sql`, 41 checks)
| Area | Checks | What it proves |
|---|---|---|
| guard | D01 | the identity really sees every row (direct superuser or BYPASSRLS, `current_user = session_user`, row security inactive on the 5 data tables) — otherwise every check is BLOCKED |
| scope | D00, D05–D07 | the tables, columns and identity sequence exist; employees, recordings and organizations are not empty (no vacuous PASS) |
| rls | D02–D04 | RLS enabled and forced on the 12 tenant tables, 26 policies |
| orgs | D08–D10 | every employee and recording points at an existing organization |
| parity | D11 | row counts equal the operator-supplied counts |
| nulls | D12–D13 | no NULL `employee_id`, `legacy_employee_id` or `organization_id` |
| dups | D14–D17 | no duplicate or all-zero employee UUIDs, no duplicate legacy ids, no duplicate (id, organization) pairs |
| manager | D20–D28 | manager links: UUID and legacy id agree, point at existing employees of the same organization |
| recording | D30–D35 | recording → employee links exist, same organization, UUID and legacy id agree |
| sequence | D40–D43 | the legacy id sequence properties, next value above the maximum, not exhausted |
Tables touched: `organizations`, `users`, `departments`, `employees`, `call_recordings` (counts), plus catalog and the one sequence.

## 2. What data access is needed, and why
Every check except D00/D02–D04/D40 needs to **read rows**, and the 12 tenant tables use `FORCE ROW LEVEL SECURITY`: an ordinary account sees no rows. So the reading identity must hold a **direct** superuser or BYPASSRLS attribute. That attribute is not granted by this project: only the owner's own existing account may be used, and no privilege may be changed to obtain it.

## 3. Two methods (the owner chooses; Method A is recommended)
| | **Method A — aggregate-only, run on the source** | **Method B — dump, restore, check the copy** |
|---|---|---|
| Data leaves the database | **No.** Output is counts and check identifiers only (grep-verified: no `password_hash`, `email`, `phone`; no row is selected) | **Yes**: a data dump of tenant tables, including `users.password_hash`, e-mails, phones and recording metadata (the 5 leaf tables can be excluded, `users` cannot) |
| Reads source data | Yes, aggregates, in one `BEGIN READ ONLY` transaction (timeout 300 s) | Yes, full rows, by `pg_dump` |
| Changes anything | No | No |
| Needs | the owner's own account with a direct BYPASSRLS or superuser attribute | the same, plus a secure place for a copy of tenant data and a cleanup |
| Extra risk | none beyond reading; load on the database is small | copy of sensitive data must be encrypted, retained minimally and destroyed |
| Documented in | this file, §4 | `uuid-verification-real-source-procedure.md` §3 |
Method B is only to be used if Method A cannot be run, and only after the owner explicitly approves **the exact data scope and the handling method** (§6). Raw data is not requested or produced by this procedure.

## 4. Method A — steps for the data owner (Windows PowerShell)
1. Stop the application writing to the database if possible (otherwise the before/after counts may differ and the run is rejected).
2. In `C:\Ai-call`, run (your own account; password typed at the prompt, never in the command):
   ```
   powershell -File database\verification\g5_real_data\run_script_b_live.ps1 -Account YOUR_OWN_ACCOUNT_NAME -DbHost localhost -DbPort 5432
   ```
   It refuses `ai_call_intelligence`, writes `g5_live_output\` with `script_b_live_output.csv`, `counts_before.csv` and `counts_after.csv`, and changes nothing.
3. Validate offline:
   ```
   node database/verification/g5_real_data/validate_script_b_live.mjs --csv g5_live_output\script_b_live_output.csv --before g5_live_output\counts_before.csv --after g5_live_output\counts_after.csv --account YOUR_OWN_ACCOUNT_NAME --operator "YOUR NAME AND ROLE"
   ```
   `evidence_ok: true` needs D01 PASS, every check as expected (all PASS; D10 and D43 INFO), Z99 PASS, stage `final` on the primary, and identical counts before and after. Evidence goes to `evidence\g5_real_data\<run id>\` with `g5_complete: false`.
4. If D01 is BLOCKED the account cannot see every row: stop; do not change any privilege.
5. If a check FAILS, that is a real data finding: send `summary.json`; never fix data to make the check pass.
6. Delete the `g5_live_output` folder after the evidence is kept (it contains only counts, but keep it tidy).
Tested only on the rehearsal's real Script B output (accepted), four altered copies (all rejected) and an empty fixture database (wrapper ran; Script B stopped at D00 and was rejected). Not run against any real database.

## 5. Tenant RLS, password hashes and personal data
- RLS is **not** changed: Script B uses the account's own existing attribute, never `--enable-row-security`, never `ALTER ... ROW LEVEL SECURITY`.
- Method A copies no password hash, e-mail, phone, customer reference or recording key. Method B would copy them (see §3).
- Row counts per table and per-organization counts are tenant-level aggregates; they appear in the output (check D10, D11) and are acceptable to share with the project team only.

## 6. Approvals required (nothing is assumed from the user's approval; the database owner decides)
1. The **owner chooses** Method A or B in writing.
2. The **owner names** the account that will be used (their own, existing) and confirms it may read all tenant rows.
3. For Method B only: the exact tables, whether `users` is included, the storage location, encryption, retention period and the deletion confirmation.
4. Confirmation that the target is `ai_call_m1_scratch` (never `ai_call_intelligence`).

## 7. Approval gate card (to be shown again immediately before running)
| Item | Method A |
|---|---|
| Database | `ai_call_m1_scratch`, host/port stated by the owner |
| Account | the owner's own existing account (name to be stated) |
| Commands | §4 steps 2 and 3 |
| Reads / changes | reads aggregates only; **changes nothing**; no role, permission, ownership or schema change |
| Expected output | `script_b_live_output.csv` (41 checks), two counts files, then an offline validation result |
| Cleanup | delete `g5_live_output`; nothing to roll back |
| Risks | a brief read load; sharing tenant-level counts; a BLOCKED result if the account lacks the attribute |

## 8. Completion
G5 is COMPLETE only when `evidence_ok` is true on a real run, the owner has reviewed the evidence in writing, and G6 is recorded. Otherwise it stays NOT STARTED or BLOCKED. The overall UUID/BIGINT verification stays INCOMPLETE until G2, G5 and G6 are all complete.
