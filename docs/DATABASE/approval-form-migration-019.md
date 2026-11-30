# Deployment approval form — Migration 019 (`019_platform_least_privilege_grants.sql`, design D9)

**This form approves migration 019 ONLY. It does not authorize migration 018 or D8 provisioning; each of those needs its own separate written approval. Approval for migration 018 does NOT authorize migration 019.**

**Prerequisite (hard):** migration 018 must already have been successfully applied **and verified** on the target before 019 runs.

All fields are to be completed by the database owner before execution. Nothing is pre-approved. No execution is permitted until the target and the backup/restore evidence below are verified.

## 1. Approver

| Field                      | Entry |
| -------------------------- | ----- |
| Database owner's full name |       |
| Role                       |       |

## 2. Target environment (must be isolated non-production)

| Field                                                                                                | Entry       |
| ---------------------------------------------------------------------------------------------------- | ----------- |
| Target database name (exact)                                                                         |             |
| Host                                                                                                 |             |
| Port                                                                                                 |             |
| Written confirmation: the target is an isolated non-production database                              | ☐ confirmed |
| Explicit confirmation: the target is **neither** `ai_call_intelligence` **nor** `ai_call_m1_scratch` | ☐ confirmed |
| PostgreSQL version (18.x required)                                                                   |             |
| Confirmation that migration 018 was applied and verified on this target (evidence reference)         |             |

**STOP condition:** if the target is `ai_call_intelligence` or `ai_call_m1_scratch`, or if 018 is not applied and verified there, execution is prohibited.

## 3. Backup and tested restore

| Field                               | Entry                    |
| ----------------------------------- | ------------------------ |
| Backup location / reference         |                          |
| Tested-restore evidence / reference | ☐ confirmed — reference: |

## 4. Script identity

| Field                                    | Entry                                                              |
| ---------------------------------------- | ------------------------------------------------------------------ |
| Migration filename                       | `database/migrations/019_platform_least_privilege_grants.sql`      |
| Exact SHA-256                            | `859E0309C48B36FEC06075D2506D182339C8BA2A72255B20BDB74AC6F433C9F4` |
| Hash re-verified on the day of execution | ☐ confirmed                                                        |

## 5. Execution

| Field                                                                                                                                                                                                                                                                                                                                                                                   | Entry                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Execution identity (role that will run it) and its authorization                                                                                                                                                                                                                                                                                                                        |                                               |
| Scope of the operation (single transaction: revoke the 012 table/sequence grants from `ai_call_platform`, then grant the exact D9 column-level least-privilege set — no write on employees, call_recordings, recording_metadata, notifications, departments, categories, roles, permissions, role_permissions, usage_logs; no SELECT on users.password_hash, users.phone, storage keys) | as defined in the migration file — accepted ☐ |
| Rollback file (`database/rollback/rollback_019_platform_least_privilege_grants.sql`) available and reviewed                                                                                                                                                                                                                                                                             | ☐ confirmed                                   |

## 6. Approval

| Field                                                     | Entry |
| --------------------------------------------------------- | ----- |
| Approval date (YYYY-MM-DD)                                |       |
| Written approval reference (ticket / e-mail id)           |       |
| Owner signature or equivalent verifiable written approval |       |

## 7. What this form does not cover

It does not authorize migration 018, D8 provisioning, any deployment of the application, or any operation against `ai_call_intelligence` or `ai_call_m1_scratch`.
