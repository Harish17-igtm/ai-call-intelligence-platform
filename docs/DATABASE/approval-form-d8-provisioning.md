# Deployment approval form — D8 platform-login provisioning (`D8_platform_login.sql`, design D8)

**D8 approval is SEPARATE from migrations 018 and 019. Approval for either migration does not authorize D8, and this form does not authorize any migration.**

D8 creates a dedicated **BYPASSRLS** login role — a privileged identity. It is explicitly not a migration, requires a superuser administrator, and must never run against `ai_call_intelligence` or `ai_call_m1_scratch`.

All fields are to be completed by the database owner before execution. Nothing is pre-approved.

## 1. Approver

| Field | Entry |
|---|---|
| Database owner's full name | |
| Role | |

## 2. Target environment (must be isolated non-production)

| Field | Entry |
|---|---|
| Target database (exact) | |
| Host | |
| Port | |
| Written confirmation: the target is an isolated non-production database | ☐ confirmed |
| Explicit confirmation: the target is **neither** `ai_call_intelligence` **nor** `ai_call_m1_scratch` | ☐ confirmed |
| Confirmation that migrations 012 and 018 are applied on the target (needed by the D8 verifier) | |

**STOP condition:** if the target is `ai_call_intelligence` or `ai_call_m1_scratch`, provisioning is prohibited regardless of any other field.

## 3. Backup and tested restore

| Field | Entry |
|---|---|
| Backup location / reference | |
| Tested-restore evidence / reference | ☐ confirmed — reference: |

## 4. Script identity

| Field | Entry |
|---|---|
| Exact D8 SQL filename | `database/provisioning/D8_platform_login.sql` |
| Exact SHA-256 | `450DC8BBDD99BDF0917ABAE9FE299BA5F89CED94CD49CF20B83B37C0A297143A` |
| Hash re-verified on the day of execution | ☐ confirmed |

## 5. Privileged platform login decision

| Field | Entry |
|---|---|
| Platform login role name (must match `^[a-z][a-z0-9_]{2,62}$`; must not be `postgres`, `m1_provisioner`, `ai_call_app`, `ai_call_platform`, `m1s_app`, `m1s_migrator`, `m1s_lookup_owner`) | |
| VALID UNTIL date and duration decision (future, at most 400 days — the credential must be rotated) | |
| Explicit acknowledgement: **this login will hold BYPASSRLS** (set directly on the role) | ☐ acknowledged |
| Reason the privileged platform identity is required (cross-tenant Super Admin endpoints cannot run under RLS) | |
| Executing administrator identity (a superuser; only a superuser can create a BYPASSRLS role) | |
| Confirmation that the executing administrator is authorized for this environment | ☐ confirmed |

## 6. Credential handling

- The password is set **interactively** in one psql session with `\password <new_role_name>` (an approved secret-entry method). It is never typed into a command line, script, file, chat message or ticket.
- ☐ **Confirmed: no password will be placed in source code, documentation, logs, evidence or version control.** The secret goes only into the server's secret store / the deployment environment configuration (`DB_PLATFORM_USER` / `DB_PLATFORM_PASSWORD` as a pair, never `postgres`, never equal to `DB_APP_USER`).
- Rotation: a new role + `\password`, then `ALTER ROLE <old> NOLOGIN` / drop, after sessions are removed.

## 7. Verification commitments (post-provisioning)

Run `database/provisioning/D8_platform_login_verify.sql` (read-only): P01–P13 must PASS, Z99 PASS — login, not superuser, direct BYPASSRLS, no CREATEROLE/CREATEDB/REPLICATION, connection limit > 0, inherits `ai_call_platform` (membership `WITH INHERIT TRUE, SET FALSE`), not a member of `ai_call_app` or any other role, owns nothing, credential expiry in the future, 018 helpers present. Then confirm `app_is_platform_identity()` is TRUE as that login.

## 8. Approval

| Field | Entry |
|---|---|
| Approval date (YYYY-MM-DD) | |
| Written approval reference (ticket / e-mail id) | |
| Owner signature or equivalent verifiable written approval | |

## 9. What this form does not cover

It does not authorize migrations 018 or 019, creation of Super Admin application credentials (a separate approval request follows only after D8 verification), any deployment of the application, or any operation against `ai_call_intelligence` or `ai_call_m1_scratch`.
