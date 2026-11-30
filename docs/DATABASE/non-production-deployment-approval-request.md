# Non-production deployment of 018, 019 and D8 — approval request

**Status: NOT APPROVED, NOT APPLIED.** A passing disposable rehearsal does not authorize any deployment.

## 1. Information the owner must supply (nothing is guessed)
| Item | Value |
|---|---|
| Environment name | ______ |
| PostgreSQL host and port (no credentials) | ______ |
| Database name (must not be `ai_call_intelligence` or `ai_call_m1_scratch`) | ______ |
| PostgreSQL version | ______ |
| Migration identity (owner of the tables; runs 018 and 019) | ______ |
| D8 identity (a superuser, because BYPASSRLS can only be granted by one) | ______ |
| Platform login name and credential expiry (`valid_until`, at most 400 days) | ______ |
| Backup or snapshot and restore plan | ______ |
| Application maintenance procedure | ______ |
| Redis instance for the HTTP tests | ______ |
| Evidence destination | ______ |

## 2. Plan once approved (stop at the first failure; never re-apply a migration whose state is uncertain)
1. Verify the target database name, version and that it is neither production nor shared scratch.
2. Read-only preflight: migrations 001–017 present, roles `ai_call_app` and `ai_call_platform` as expected, neither 018 nor 019 already applied.
3. Confirm the backup or snapshot exists.
4. Apply `018_platform_identity_helper.sql`, then verify. Apply `019_platform_least_privilege_grants.sql`, then verify.
5. Run `D8_platform_login.sql` with `-v valid_until=...`, set the password interactively, run `D8_platform_login_verify.sql` (all of P01–P13 and Z99 must pass).
6. Run the platform integration tests and the HTTP tests against the target, then the tenant-isolation and privilege-regression tests.
7. Check rollback readiness by reading the rollback scripts and running them on a disposable copy only; no destructive rollback on the target without separate approval.
8. Capture evidence (no secrets) in the approved destination.

Migration SHA-256 values to be verified before applying are in `docs/DATABASE/phase-a-audit-report.md`.

## 3. Rollback
`database/rollback/rollback_019_platform_least_privilege_grants.sql`, then `rollback_018_platform_identity_helper.sql`, then drop the platform login (the reverse order; the 018 and 019 rollbacks were rehearsed on copies of the disposable database, dropping the login was not).

## 4. Browser acceptance (after deployment)
Run against the approved environment with the real backend and Redis, covering the list in the master prompt (login, invalid credentials, rate limiting, logout/expiry, each Super Admin page, empty/error states, tenant-user redirect before any platform request, responsive layout, accessibility basics). It has not been run.

## 5. Owner approval (to be completed by the owner)
Approved by: ______  Date: ______  Reference: ______
