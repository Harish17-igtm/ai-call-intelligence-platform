# Phase A — read-only audit (2026-11-29)

## Migration and script hashes (SHA-256, to be re-verified before any deployment)
| File | SHA-256 |
|---|---|
| 015_employee_uuid_expand.sql | 3fb9e2e8308c681a1bb509d353ab13d452c65444e4877e54e29c36b953aecad4 |
| 016_employee_uuid_backfill_validate.sql | c049dc93b8c9212e28fff78c0cf68addc2b5f25b46143fd181c231370145758e |
| 017_employee_uuid_cutover.sql | b3dfa45bac8d437d7d18604a60b991981688ee816043a830e518e847f566cbd0 |
| 018_platform_identity_helper.sql | 2edef664b4bc34dc11f0d227828cd0cf5031f63e171fb986b4593ede3d67345b |
| 019_platform_least_privilege_grants.sql | 859e0309c48b36fec06075d2506d182339c8ba2a72255b20bdb74ac6f433c9f4 |
| rollback_018 / rollback_019 | 71ced868…d290 / c1c91113…56c5 |
| D8_platform_login.sql | changed in this phase (credential expiry added); re-hash before use |

Migrations 001–014 hashes were also recorded in the same listing; they are unchanged by this work.

## Evidence
- UUID matrix, final: `evidence/uuid_rehearsal/r20261129050914` (99/99, validator ok). Earlier runs carry INVALID_RUN or SUPERSEDED markers; `r20261129043330` has no marker but is no longer the final run.
- Platform rehearsal, final: `evidence/platform_rehearsal/p20261129051809` (validator ok, no failed stages, integration 37/37), produced after the D8 change below. `p20261129050343` predates it and does not test the expiry.
- Nothing was overwritten or deleted.

## Findings
| # | Finding | Action |
|---|---|---|
| 1 | D8 created the platform login with no credential expiry | Fixed: `valid_until` is now required (future, at most 400 days), `VALID UNTIL` is set, and verifier check P13 tests it. Rehearsal rerun passed. |
| 2 | Docs pointed at an older UUID evidence run | Updated to `r20261129050914`. |
| 3 | No script in 018, 019, D8 or the rehearsals defaults to production or shared scratch (D8 requires an explicit target database; the harness refuses those names). The older M1R scripts name the scratch database but guard on it and are read-only or create-only. | None needed. |
| 4 | The real-source dump identity has not been proven least-privilege on a disposable instance (the schema-only variant in particular) | Open: next independent task, needs no approval. |
| 5 | The UUID evidence validator checks the plan, hash chain, per-check comparison and tamper probes; it cannot validate operator-supplied real-source facts | Documented in the procedure. |

## Gate status
G2 BLOCKED (owner decision: `g2-dump-identity-authorization-request.md`). G5 NOT STARTED. G6 PENDING (`g6-owner-acceptance-record.md`, unsigned). 018, 019 and D8 NOT APPLIED outside the disposable instance (`non-production-deployment-approval-request.md`). Browser acceptance NOT RUN.
