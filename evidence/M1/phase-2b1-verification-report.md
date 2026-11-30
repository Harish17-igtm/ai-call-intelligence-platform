# AI Call Intelligence Platform — Phase 2B.1 Verification Report

**Status:** Draft based on manually collected, owner-supplied evidence  
**Inspection target:** Scratch database `ai_call_m1_scratch`  
**Production database:** Not inspected

## 1. Executive summary

The owner-supplied PostgreSQL evidence describes a read-only inspection of `ai_call_m1_scratch` using the non-superuser login `m1s_auditor`. The supplied results report 16 application tables, 12 tenant tables with both row-level security (RLS) flags enabled, four global reference tables without those flags, broad table grants for `ai_call_platform`, and a `SECURITY DEFINER` login lookup function owned by `m1s_lookup_owner`.

These results are **scratch-only** and were supplied by the project owner. They were not independently reproduced for this report. They do not establish production database state or fully establish policy correctness, migration history, or end-to-end platform authorization.

A dedicated platform application login was not present in the supplied scratch login-role inventory. The previously identified discrepancy between migration 012 and migration 014’s platform-actor checks remains unresolved by the supplied evidence. **Phase 2C implementation is not ready.**

## 2. Scope and restrictions

This report drafts findings from the manually collected evidence supplied by the project owner. The report author did not:

- Connect to PostgreSQL or execute SQL.
- Inspect or connect to production or scratch databases.
- Use superuser credentials.
- Read environment files or secrets.
- Change source, SQL, database objects, roles, memberships, privileges, grants, RLS, policies, or migrations.
- Stage, commit, push, reset, clean, stash, or restore Git changes.

The evidence below is classified as **VERIFIED IN SCRATCH** when it was reported in the owner-supplied inspection output. It is not independent verification by this report’s author.

## 3. Inspection target and identity

**VERIFIED IN SCRATCH — owner-supplied evidence**

- Database: `ai_call_m1_scratch`
- PostgreSQL version reported: `18.6`
- `current_database`: `ai_call_m1_scratch`
- `current_user` and `session_user`: `m1s_auditor`
- `current_schema`: `public`
- `transaction_read_only`: `on`
- Supplied SQL inspections reportedly ran in read-only transactions and ended with `ROLLBACK`.

This evidence applies to the scratch database only. It does not verify production access or state.

## 4. Application table inventory

**VERIFIED IN SCRATCH — owner-supplied evidence**

The catalog inspection reportedly returned exactly 16 application tables:

1. `audit_logs`
2. `call_categories`
3. `call_recordings`
4. `departments`
5. `employees`
6. `notifications`
7. `organization_subscriptions`
8. `organizations`
9. `permissions`
10. `product_services`
11. `recording_metadata`
12. `role_permissions`
13. `roles`
14. `subscription_plans`
15. `usage_logs`
16. `users`

The supplied result matches the expected 16-table application inventory.

## 5. RLS enabled and forced results

**VERIFIED IN SCRATCH — owner-supplied evidence**

Both `relrowsecurity` and `relforcerowsecurity` reportedly returned `true` for these 12 tenant tables:

- `audit_logs`
- `call_categories`
- `call_recordings`
- `departments`
- `employees`
- `notifications`
- `organization_subscriptions`
- `organizations`
- `product_services`
- `recording_metadata`
- `usage_logs`
- `users`

Both flags reportedly returned `false` for these four global reference tables:

- `permissions`
- `role_permissions`
- `roles`
- `subscription_plans`

The earlier searches against `information_schema.tables` returned no application rows, but a later `pg_catalog.pg_class` inspection returned all 16. The empty information-schema results therefore did **not** establish that the database was empty; the auditor’s visibility or privileges affected that query.

RLS flags alone do not verify that the policies are correct, complete, or effective for every application operation.

## 6. Platform group table grants

**VERIFIED IN SCRATCH — owner-supplied evidence**

The supplied catalog result reports 46 table privilege entries granted to `ai_call_platform`:

- `SELECT` on all 16 application tables.
- `INSERT` on all 16 application tables.
- `UPDATE` on most application tables.
- `DELETE` on `role_permissions`.
- None of the reported privilege entries were grantable.

These are broad grants and require carefully guarded platform-service authorization and transaction design. The grants themselves do not establish RLS bypass: grants authorize operations at the privilege layer, while RLS is a separate row-access control layer.

## 7. Role attributes

**VERIFIED IN SCRATCH — owner-supplied evidence**

| Role | LOGIN | SUPERUSER | INHERIT | BYPASSRLS | CREATEDB / CREATEROLE |
|---|---:|---:|---:|---:|---:|
| `ai_call_app` | No | No | Yes | No | No / No |
| `ai_call_platform` | No | No | Yes | No | No / No |
| `m1s_app` | Yes | No | Yes | No | No / No |
| `m1s_auditor` | Yes | No | No | No | No / No |
| `m1s_lookup_owner` | No | No | No | Yes | No / No |
| `m1s_migrator` | Yes | No | No | No | No / No |

`m1s_lookup_owner` is a `NOLOGIN` role with `BYPASSRLS`; it is not a platform application login.

## 8. Role memberships

**VERIFIED IN SCRATCH — owner-supplied evidence**

- `m1s_app` is a member of `ai_call_app`:
  - `ADMIN = false`
  - `INHERIT = true`
  - `SET = false`
- No `m1s_app` membership in `ai_call_platform` was reported.
- No membership in either application group was reported for `m1s_auditor`, `m1s_migrator`, or `m1s_lookup_owner`.
- No direct role memberships for finance_user were returned by the supplied membership query.
- `m1_provisioner` was reported as a member of each of `m1s_app`, `m1s_auditor`, `m1s_lookup_owner`, `m1s_migrator`, and `m1s_tester`. Each membership reportedly had `ADMIN = true`, `INHERIT = false`, and `SET = false`.

These are scratch findings from the supplied output; production membership remains unverified.

## 9. Login-role inventory

**VERIFIED IN SCRATCH — owner-supplied evidence**

The supplied inspection reported seven `LOGIN` roles:

| Role | SUPERUSER | BYPASSRLS |
|---|---:|---:|
| `finance_user` | No | No |
| `m1_provisioner` | No | Yes |
| `m1s_app` | No | No |
| `m1s_auditor` | No | No |
| `m1s_migrator` | No | No |
| `m1s_tester` | No | No |
| `postgres` | Yes | Yes |

The supplied inventory did not contain a dedicated platform login role.

`m1_provisioner` reportedly has `CREATEDB` and `CREATEROLE` and `BYPASSRLS`, in addition to `ADMIN` membership options on the listed scratch roles. It is a privileged provisioning identity and must not be used as the platform application login. `postgres` was reportedly not used for the inspection. `finance_user` must not be assumed to be a platform role.

## 10. Authentication lookup function security

**VERIFIED IN SCRATCH — owner-supplied evidence**

Metadata for `public.auth_find_login_accounts(text,text)` reportedly showed:

- Owner: `m1s_lookup_owner`
- `SECURITY DEFINER`: enabled
- Volatility: `STABLE`
- Function `search_path`: `pg_catalog, pg_temp`
- Owner `EXECUTE`: present
- `ai_call_app` `EXECUTE`: present
- `PUBLIC EXECUTE`: absent from the returned ACL.

The function was not executed, and no account data or password hashes were retrieved. The supplied ACL output does not establish production function ownership or grants.

## 11. Migration-history discovery

**VERIFIED IN SCRATCH — owner-supplied evidence**

A name-based search of `pg_catalog.pg_class` for application table names containing `migration`, `schema`, or `version` reportedly matched only `pg_catalog.pg_conversion`.

This search did not find an application migration-history table by those names. It does **not** prove that migrations were not applied, nor does it independently verify that migrations 001–014 were all applied. The expected tables and RLS flags provide supporting schema evidence, not complete migration-history proof.

## 12. Security observations and risks

1. `ai_call_platform` is a `NOLOGIN` group role and reportedly has broad table grants.
2. A separate platform login with carefully controlled `BYPASSRLS` and the required platform-group membership was not verified.
3. The supplied scratch login inventory did not contain a dedicated platform login.
4. `m1_provisioner` is privileged and must not become the platform application login.
5. `m1s_lookup_owner` has `BYPASSRLS`, is `NOLOGIN`, and owns the `SECURITY DEFINER` lookup function. These properties do not make it a suitable application login.
6. The previously reported migration 012 / migration 014 platform actor-validation discrepancy remains unresolved by the supplied evidence. Migration 012 reportedly accepts a superuser or platform-group member; migration 014 was previously documented as requiring a login with directly set `BYPASSRLS` and inherited `ai_call_platform` membership, or a superuser.
7. Broad grants and `BYPASSRLS` make a strict platform transaction boundary and server-side authorization essential.
8. A frontend-only `SUPER_ADMIN` route guard is not backend authorization.
9. Production roles, memberships, grants, RLS, function owners, and migration state remain unverified.
10. Usage metering, AI-limit enforcement, and persistent platform settings are separate implementation concerns and are not verified by this schema inspection.

## 13. Confirmed findings

**VERIFIED IN SCRATCH — owner-supplied evidence**

- The reported catalog inspection listed the expected 16 application tables.
- The reported RLS flags match the expected division of 12 tenant tables and four global reference tables.
- The reported platform group grants are broad and none of the listed entries were grantable.
- `ai_call_platform` was reported as a non-login group role without `BYPASSRLS`.
- `m1s_lookup_owner` was reported as `NOLOGIN` with `BYPASSRLS` and as the owner of the lookup function.
- The supplied login inventory contained no dedicated platform login.
- The supplied migration-name search did not find an application migration-history table under the searched names.

These are findings about the supplied scratch evidence, not production.

## 14. Unverified and unresolved findings

**NOT VERIFIED**

- Production database connectivity and state.
- Production roles, role memberships, grants, RLS configuration, policies, function ownership, or migration state.
- Whether all migrations 001–014 are applied to scratch or production.
- Policy correctness and application-level enforcement across all operations.
- A dedicated platform login and its permissions.
- End-to-end platform authentication or backend authorization.
- Usage metering, AI-limit enforcement, and persistent platform settings.

**REQUIRES SEPARATE APPROVAL**

- Any production inspection or connection.
- Any role, membership, grant, privilege, RLS, policy, function, or migration change.
- Any implementation of platform authentication, platform APIs, or a platform transaction boundary.

## 15. Production verification requirements

Production verification requires a separately approved, non-superuser, read-only inspection plan and account. It must not reuse superuser or privileged provisioning credentials as a substitute for a dedicated platform identity. No production connection or permission change is authorized by this report.

## 16. Phase 2C readiness recommendation

**Do not declare Phase 2C implementation ready.** Recommended sequence:

### Phase 2B.2 — Production inspection plan

Prepare and approve a production read-only inspection plan using a non-superuser account. This report does not connect to production or change privileges.

### Phase 2C.1 — Platform authentication design

Design platform authentication separately from tenant authentication, including:

- A separate platform login identity.
- A separate platform token audience or type.
- Current role and account-status checks.
- Fail-closed platform authentication middleware.
- Rejection of tenant tokens at platform routes.
- No password-hash exposure.

### Phase 2C.2 — Guarded platform transaction boundary

Design and test:

- Actor identity context.
- Explicit platform-pool use.
- Transaction rollback and connection release/discard handling.
- No accidental fallback to the tenant pool.
- Separation tests for tenant and platform access.

### Phase 2D — Platform APIs

Implement only separately approved platform APIs with explicit authorization and audit behavior.

### Phase 2E — Separate product controls

Treat usage metering, AI-limit enforcement, and persistent settings as separate approved work.

No Phase 2C, 2D, or 2E implementation is included in this report.

## 17. Git working-tree preservation status

At the time of this audit:

- Modified tracked entries: **33**
- Staged paths: **0**
- Untracked entries: **48**
- Branch: `master`

The counts match the historical baseline. No attempt was made to alter the working tree.

## 18. Final conclusion

The supplied evidence supports specific scratch-schema and role observations, but it does not establish production state or complete migration history. The missing dedicated platform login and unresolved actor-validation discrepancy are material blockers. Phase 2C should wait until the approved production read-only plan and platform security design are complete.

**Overall decision: Phase 2C is not ready for implementation.**
