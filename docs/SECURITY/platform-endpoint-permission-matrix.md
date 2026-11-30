# Platform (Super Admin) endpoint permission matrix — design D9

Every endpoint below runs through `withPlatformActorTransaction` (design D10): one transaction on the private platform pool, the
database re-verifies that the connection is the platform identity (`public.app_is_platform_identity()`, migration 018) and that the
actor is an **active SUPER_ADMIN**, the actor is set **transaction-locally**, and writes insert their audit row **in the same
transaction**. The database login (`DB_PLATFORM_USER`, design D8) holds **no direct privileges**; everything comes from the group role
`ai_call_platform`, whose grants are exactly those in migration `019_platform_least_privilege_grants.sql` (column-level where possible).
Anything not listed here is denied by PostgreSQL (SQLSTATE 42501) — proven by `tests/integration/platform-database.integration.test.ts`.

Cross-tenant access: **yes for every endpoint** (that is the purpose of the platform identity: it bypasses row-level security through
the BYPASSRLS attribute of the dedicated login). No tenant login can reach these endpoints or this pool.

| # | Method and route | Purpose | Tables and columns read | Tables and columns written | Audit event (same transaction) |
|---|---|---|---|---|---|
| 1 | `GET /api/platform/overview` | System-wide totals | `organizations(status)`, `users(role_id,status)`, `roles(role_id,role_code)`, `employees(employee_id)`, `call_recordings(deleted_at,created_at,file_size_bytes,duration_seconds)`, `organization_subscriptions(status)` | — | none (read) |
| 2 | `GET /api/platform/organizations` | Organization list (search, status, pagination) | `organizations(*)`, `organization_subscriptions(organization_id,plan_id,status)`, `subscription_plans(plan_id,plan_name,plan_code)`, `employees(employee_id,organization_id)` | — | none |
| 3 | `GET /api/platform/organizations/:organizationId` | Organization detail | as 2, plus `users(user_id,organization_id,role_id,full_name,email,status,last_login_at,created_at)`, `roles`, `organization_subscriptions(limits)`, `call_recordings(recording_id,organization_id,deleted_at,file_size_bytes)` | — | none |
| 4 | `PATCH /api/platform/organizations/:organizationId/status` | Activate / deactivate / suspend an organization | `organizations(organization_id,status)` (row lock) | `organizations(status,updated_at)` | `platform.organization.status_changed` (org id, from, to, reason) |
| 5 | `GET /api/platform/company-admins` | Company administrators (filters, pagination) | `users(user_id,organization_id,role_id,full_name,email,status,last_login_at,created_at)`, `roles(role_id,role_code)`, `organizations(company_name)` | — | none |
| 6 | `PATCH /api/platform/company-admins/:userId/status` | Suspend / reactivate a company administrator | as 5 (row lock) | `users(status,updated_at)` (trigger `users_enforce_role_rules` also reads `roles`) | `platform.company_admin.status_changed` |
| 7 | `GET /api/platform/subscription-plans` | Plans and how many organizations use each | `subscription_plans(*)`, `organization_subscriptions(plan_id,status)` | — | none |
| 8 | `POST /api/platform/subscription-plans` | Create a plan | — | `subscription_plans(plan_code,plan_name,description,status,limits…)` + sequence `subscription_plans_plan_id_seq` | `platform.subscription_plan.created` |
| 9 | `PATCH /api/platform/subscription-plans/:planId` | Edit / retire a plan (plan code is immutable) | `subscription_plans(plan_id,plan_code,plan_name,description,status)` (row lock) | `subscription_plans(plan_name,description,status,limits…,updated_at)` | `platform.subscription_plan.updated` (changed field names only) |
| 10 | `GET /api/platform/ai-limits` | Current subscriptions with limits (AI usage is reported as `null`, "not tracked yet": nothing records it) | `organization_subscriptions(*)`, `organizations(organization_id,company_name)`, `subscription_plans(plan_id,plan_name)` | — | none |
| 11 | `PUT /api/platform/organizations/:organizationId/subscription/limits` | Change the six limits of the current subscription | `organization_subscriptions(limits, subscription_id, organization_id, status)` (row lock) | `organization_subscriptions(max_employees,monthly_audio_minutes,storage_limit_bytes,monthly_ai_analyses,monthly_reports,retention_days,updated_at)` | `platform.subscription_limits.updated` (before and after limits, reason) |
| 12 | `GET /api/platform/usage` | Per-organization usage for a month | `organizations(...)`, `employees(employee_id,organization_id)`, `call_recordings(organization_id,file_size_bytes,duration_seconds,deleted_at,created_at)` (audio minutes = measured recording lengths, as in the overview, plus the count of recordings with an unknown length; AI analyses reported as `null`) | — | none |
| 13 | `GET /api/platform/audit-logs` | Audit history (filters, pagination) | `audit_logs(audit_log_id,organization_id,actor_type,user_id,action,entity_type,entity_id,description,created_at)`, `users(user_id,full_name)` — **never** `details`, `ip_address`, `user_agent` | — | none |
| 14 | `GET /api/platform/settings` | Fixed security configuration (read-only text) | — (nothing from the database or environment) | — | none |

Note (D1/D4 fix): neither `/ai-limits` nor `/usage` reads `usage_logs` any more. The `SELECT` grant on `usage_logs` in migration 019 is therefore currently unused; an applied migration is never edited, so removing that grant would be a separate, approved migration.

Platform authentication (`/api/auth/login` without an organization code, `/api/platform/auth/me`) additionally reads `users(user_id,organization_id,role_id,full_name,email,status)` and `roles(role_id,role_code)` through `withPlatformTransaction` (no actor), and the login lookup runs on the tenant pool through the fixed `auth_find_login_accounts` function.

## Expected denials (all tested against PostgreSQL 18)

`users.password_hash`, `users.phone`, any `users` write except `status`/`updated_at`; creating, editing (other than status) or deleting an
organization; any `call_recordings` column beyond the aggregate ones, any write, `storage_key`; all of `recording_metadata`,
`notifications`, `departments`, `role_permissions`; any `employees` column but ids, any write; `usage_logs` write; `subscription_plans.plan_code` edit;
`organization_subscriptions` status edit or creation; `audit_logs` details / ip address / user agent, `UPDATE`, `DELETE`.

## Not implemented in this release (deliberately)

* Creating organizations or company-admin accounts (needs a reviewed onboarding and password-delivery flow; first administrators are created by the provisioning script).
* Assigning a subscription to an organization (needs the subscription lifecycle and billing rules; billing is out of scope per the SRS).
* Item-level recording or employee access (sensitive personal data; the SRS says "monitor system usage", which the aggregate endpoints satisfy).
* Editable platform settings (no settings table exists).
