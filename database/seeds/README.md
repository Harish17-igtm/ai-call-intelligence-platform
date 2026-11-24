# Seed Data

This folder will hold SQL files that insert **starter data**, kept separate from the
schema migrations in `../migrations/`.

## Rules

- Seeds run **after** all migrations have been applied.
- Every seed file must be reviewed before it is executed.
- Never put real passwords, password hashes, tokens, real customer data or real call
  recordings in seed files.
- Seeds must be safe to re-run: insert by natural key (for example `role_code`,
  `permission_code`, `organization_code`) and never create duplicates.

## Planned seed content (approved, not yet written)

1. **Roles** — exactly four role codes. The `users` trigger in migration 012 depends
   on the Super Admin code being spelled exactly `SUPER_ADMIN`:
   `SUPER_ADMIN`, `COMPANY_ADMIN`, `MANAGER`, `EMPLOYEE`.
2. **Permissions** and **role-permission assignments** based on SRS §2.
3. **Initial organization: Rizz Tech** — `organization_id` `h2h001`, organization code
   `h2h2026`, status `active`. It is reported as already present in the database, so the
   seed must **not** insert it a second time. No other organization (for example
   Durozen) is created.

Platform `SUPER_ADMIN` accounts must have `organization_id = NULL` and can only be
created by a superuser or the platform role (enforced in migration 012).

> **Current status:** no seed files exist yet. Seed data will be created in a later,
> approved task.
