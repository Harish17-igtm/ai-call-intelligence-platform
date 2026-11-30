# Retention and deletion policy — PROPOSAL for the owner's decision

**Status: DRAFT, not approved. No deletion job, code, schema change or setting exists, and none will be built until the owner approves the decisions in section 4.** Facts below come from this working tree on 2026-11-29. This is not legal advice: retention periods for call recordings and personal data have legal consequences, so the owner should have the final policy reviewed by someone qualified for the countries and customers involved.

## 1. What exists today
- `retention_days` is a number a Super Admin can store per organization subscription (and per plan): at least 1, or empty (= keep for ever). **Nothing reads it.** It is not enforced.
- `call_recordings` has `created_at`, `recording_date`, `uploaded_at`, a soft-delete column `deleted_at`, and the stored audio object in the private RustFS bucket (`storage_bucket`, `storage_key`).
- **The application can never hard-delete a recording row:** the tenant and platform roles hold `SELECT, INSERT, UPDATE` on `call_recordings`, not `DELETE`. Removing a recording is therefore always "mark `deleted_at`" plus "remove the audio object".
- Audit logs are append-only and are not part of retention.
- Failed uploads already remove their object; abandoned `uploading` rows are not cleaned up by any job today.
- Backups: not described anywhere in the repository (their retention is unknown).

## 2. What retention would mean (proposal)
A recording becomes **due** when it is older than the organization's `retention_days`. Due recordings go through four stages, never straight to deletion:
1. **Notice:** the organization's company administrators are told what will be removed and when (the `notifications` table exists for this).
2. **Soft delete:** `deleted_at` is set. The recording disappears from lists, search, playback and the storage count. The audio object is **kept** during the grace period, so an administrator or the platform can restore it.
3. **Purge:** after the grace period the audio object is deleted from storage and the row is marked as purged. The row itself stays (no personal audio, no key needed) so the audit trail and counts remain.
4. **Report:** every run writes an aggregated, auditable record per organization (how many recordings were noticed, soft-deleted, purged, skipped) without personal data.

Out of scope for retention: employees, users, organizations, audit logs, subscriptions, notifications. A person's request to erase their data (a right-to-erasure request) is a different, manual process and is not covered here.

## 3. Safeguards that must exist before any job runs
- **Dry run first:** a mode that only lists what would happen, per organization, and deletes nothing. The first real run in any organization needs the owner's go-ahead for that organization.
- **Safe default:** an empty `retention_days` means keep for ever. A new floor for the setting (see decision 5): today the minimum is 1 day, so a typing mistake ("1" instead of "100") would make the whole archive due after one day.
- **Per-run limits:** a maximum number or percentage of an organization's recordings that one run may soft-delete; above it the run stops and reports instead of continuing.
- **Kill switch:** one setting that stops every stage immediately.
- **Restore path:** during the grace period a soft-deleted recording can be restored with its object intact.
- **Least privilege:** the job uses its own database identity limited to `UPDATE` of `deleted_at`/purge fields and a storage credential limited to deleting objects in that bucket; it cannot read audio and cannot delete rows. Creating that identity is a privileged change that needs its own approval and a rehearsal on a disposable database.
- **Order of operations:** never delete an object before its row says "purge allowed"; if the object delete fails, the row stays in the grace state and the run reports it.
- **Monitoring:** counts and errors of every run are visible to the Super Admin; an unexpectedly large run raises an alert.

## 4. Decisions the owner must make (recommendations in the last column)
| # | Decision | Recommended |
|---|---|---|
| 1 | From which date does the clock start: upload date, call date (`recording_date`) or creation time? | upload time (`uploaded_at`): a recording uploaded late is not removed the same day |
| 2 | What does an empty `retention_days` mean? | keep for ever |
| 3 | Grace period between soft delete and purge | 30 days |
| 4 | Notice period before the soft delete, and who is told | 14 days; all active company administrators of the organization |
| 5 | Minimum allowed `retention_days` | 30 days (the Super Admin page and the API would refuse lower values; today the floor is 1) |
| 6 | Can an organization (not only the platform) change its own retention? | no, only the Super Admin, with a reason recorded in the audit log |
| 7 | Legal hold: must a recording or an organization be exempt from deletion on request? | yes; this needs a new schema field and its own design |
| 8 | Which related data is removed with the audio (transcripts or analysis results, if they exist later)? | everything derived from the recording; decided when those features exist |
| 9 | Backups: how long do backups keep removed recordings, and is that stated to customers? | state it explicitly in the customer terms |
| 10 | Who approves enabling retention for the first time, in each organization? | the owner, in writing, after a dry-run report |
| 11 | Which countries' rules apply to your customers? | to be answered with legal advice before any date is fixed |

## 5. Phased plan (each phase needs its own written approval)
- **Phase R0 (this document):** the owner answers section 4; legal review of the periods.
- **Phase R1:** dry-run report only (read-only; no deletion code path exists yet). Shows per organization what would be due.
- **Phase R2:** notices and soft delete with restore, behind the kill switch, enabled for one test organization first.
- **Phase R3:** purge of audio objects after the grace period, with its own database and storage identities, rehearsed on a disposable PostgreSQL and a disposable bucket.
Each phase includes tests on disposable infrastructure, an updated privilege matrix, and a rollback plan.

## 6. What this document does not do
It does not delete or schedule the deletion of anything, does not change `retention_days` behavior, and does not make any claim about what the law requires.
