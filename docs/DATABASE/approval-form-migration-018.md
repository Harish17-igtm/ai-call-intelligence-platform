# Deployment approval form — Migration 018 (`018_platform_identity_helper.sql`, design D7)

**This form approves migration 018 ONLY. It does not authorize migration 019 or D8 provisioning; each of those needs its own separate written approval.**

All fields are to be completed by the database owner before execution. Nothing is pre-approved.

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

**STOP condition:** if the target is `ai_call_intelligence` or `ai_call_m1_scratch`, execution is prohibited regardless of any other field.

## 3. Backup and tested restore

| Field                                                                                     | Entry                    |
| ----------------------------------------------------------------------------------------- | ------------------------ |
| Backup location / reference                                                               |                          |
| Tested-restore evidence / reference (a restore from that backup has actually been tested) | ☐ confirmed — reference: |

## 4. Script identity

| Field                                    | Entry                                                              |
| ---------------------------------------- | ------------------------------------------------------------------ |
| Migration filename                       | `database/migrations/018_platform_identity_helper.sql`             |
| Exact SHA-256                            | `2EDEF664B4BC34DC11F0D227828CD0CF5031F63E171FB986B4593EDE3D67345B` |
| Hash re-verified on the day of execution | ☐ confirmed                                                        |

## 5. Execution

| Field                                                                                                                                                                                                           | Entry                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Execution identity (role that will run it) and its authorization                                                                                                                                                |                                               |
| Scope of the operation (single transaction: create the two identity-helper functions, revoke PUBLIC EXECUTE, grant EXECUTE to `ai_call_app` / `ai_call_platform`, rewrite `audit_logs_validate_actor()` per D7) | as defined in the migration file — accepted ☐ |
| Rollback file (`database/rollback/rollback_018_platform_identity_helper.sql`) available and reviewed                                                                                                            | ☐ confirmed                                   |

## 6. Approval

| Field                                                     | Entry |
| --------------------------------------------------------- | ----- |
| Approval date (YYYY-MM-DD)                                |       |
| Written approval reference (ticket / e-mail id)           |       |
| Owner signature or equivalent verifiable written approval |       |

## 7. What this form does not cover

It does not authorize migration 019, D8 provisioning, any grant/role/ACL/RLS change, any deployment of the application, or any operation against `ai_call_intelligence` or `ai_call_m1_scratch`.
