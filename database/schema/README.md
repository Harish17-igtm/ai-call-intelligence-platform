# Database Schema Documentation

This folder documents the database design for `ai_call_intelligence`.

It is **documentation only**. Nothing in this folder is executed against the database.
The real database structure is defined by the numbered files in `../migrations/`.

## Planned contents

- Entity-relationship overview (tables and how they connect).
- Table-by-table description of columns and their purpose.
- Tenant isolation notes (which tables carry `organization_id`).
- Mapping from SRS §17 entities to database tables.

> **Current status:** the schema is defined in migrations 001–014 (see `../README.md`
> for the table list, tenant isolation, RLS, platform audit controls and trigger
> behaviour). All 14 migrations have been applied successfully to the scratch database
> `ai_call_intelligence_migration_test2` for testing only. The real database migration
> status has not been independently verified. Phase 1 runtime results (155/155
> mandatory checks) are recorded in `../README.md` section 12 as owner-reported
> execution results; raw output not independently reviewed by Claude Code. The detailed
> schema documentation listed above (ER overview, column descriptions, tenant notes,
> SRS §17 mapping) has not been written yet.
