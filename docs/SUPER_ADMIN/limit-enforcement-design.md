# D6 — Subscription limit enforcement: design and Phase 1 status

**Status: design approved by the owner; Phase 1 (employee limit) and Phase 2 (storage limit at upload) IMPLEMENTED on 2026-11-29. Phase 3 was approved but has NOTHING to enforce yet (section 10).** The text below is the approved design; sections 8 to 10 record exactly what was built and found. Facts below come from reading this working tree on 2026-11-29.

## 1. Where things stand
A Super Admin can store six limits per current subscription (`PUT /api/platform/organizations/:id/subscription/limits`), and plans carry default limits. A search of `backend/src` finds no code outside the platform module that reads any limit, so **nothing is enforced today**. `NULL` means unlimited. One current subscription per organization is guaranteed by the unique index `uq_organization_subscriptions_one_current` (statuses `trial`, `active`, `suspended`).

## 2. What can be enforced, and where
| Limit | Natural hook | Can it be enforced now? | Notes |
|---|---|---|---|
| `max_employees` | `createEmployee` (`employees.service.ts`), which already takes an organization row lock (`lockOrganization`) inside its transaction | **Yes** | count employees of the organization inside that transaction, then insert; the lock makes concurrent creates safe. Reactivation (`updateEmployee`) is a decision (below). |
| `storage_limit_bytes` | `uploadRecording` → `reserveRecording` (`recordings.service.ts`), where the new file size (`upload.file.sizeBytes`) is known | **Yes** | current usage = sum of `file_size_bytes` of recordings not deleted (the definition the platform pages already use) plus the new file; needs the same serialization as above (lock) to avoid two uploads passing together. |
| `monthly_audio_minutes` | upload | **Not reliably** | recording duration may not be known at upload time (it is read later); would need duration at upload or enforcement after processing. |
| `monthly_ai_analyses` | AI analysis step | **No** | no AI analysis feature exists yet and nothing records usage. |
| `monthly_reports` | report generation | **No** | no report feature exists yet. |
| `retention_days` | a scheduled cleanup job | **No** | no retention/deletion job exists; deleting data is irreversible and needs its own approval and design. |
So a first phase can honestly cover **employees and storage**; the other four stay "stored, not enforced" and must keep being labelled so.

## 3. Security design
- **Tenant side must never be able to change a limit.** The enforcement check reads the organization's own current subscription limits; no tenant write path to `organization_subscriptions` is added.
- **Read access for the tenant role** (`ai_call_app`): RLS policies for `organization_subscriptions` already exist (`organization_subscriptions_tenant_access`), but whether the role also holds table privileges must be confirmed before coding. If a new privilege or a narrow `SECURITY INVOKER` lookup function is needed, that is a **migration** and needs separate approval (an applied migration is never edited).
- Enforcement lives in the **backend service layer** inside the same tenant transaction as the insert, never in the frontend; the UI only shows the resulting message.
- Errors reveal only the limit name and the numbers the organization already sees, never other tenants' data.
- Every block is **not** audited by default (avoids log flooding); optionally one aggregated audit event per day per organization.

## 4. Behavior decisions the owner must make
1. **No current subscription:** allow (unlimited) or block? Recommended: allow, to avoid locking out organizations that were never assigned a plan, and show it in the Super Admin pages.
2. **Suspended or expired subscription:** recommended: still enforce the stored limits; suspension of the organization itself is already handled at sign-in.
3. **Already over the limit** (limit lowered below current use): recommended: never delete or hide anything; only block **new** creation/upload.
4. **Reactivating a deactivated employee** counts against `max_employees`: recommended yes (it increases the active headcount); define whether deactivated employees count at all (recommended: only active employees count).
5. **What the user sees:** HTTP `409` with code `LIMIT_EXCEEDED` and a message such as "Your plan allows 25 employees. Contact your administrator." The frontend shows that text.
6. **Trial subscriptions** follow the same limits as active ones (recommended).
7. Whether storage counts soft-deleted recordings (recommended: no, consistent with the platform pages).

## 5. Implementation plan (phased, each phase separately approved)
- **Phase 0 (this document):** decisions in section 4; confirm tenant read privileges.
- **Phase 1:** employee limit: one new function in the employees service (count + compare inside the existing transaction), tests with a fake database and a disposable PostgreSQL 18 test (concurrent creates must not exceed the limit), frontend message mapping, documentation update. Any needed privilege goes in a new migration, rehearsed on a disposable instance first.
- **Phase 2:** storage limit at upload (same pattern; includes an upload that is exactly at the limit and concurrent uploads).
- **Phase 3 (only when the features exist):** audio minutes, AI analyses, reports, retention job. Each needs its own design; retention in particular needs a deletion policy and a dry-run mode.

## 6. Risks
- Blocking a customer by mistake (wrong count, wrong status handling): mitigate with tests for NULL, 0, exact-limit and over-limit cases, and by enforcing only on **new** work.
- Race conditions: mitigate with the organization row lock and a concurrency test on real PostgreSQL.
- A new tenant read privilege widens the tenant role: mitigate with a narrow lookup, RLS kept forced, and the privilege matrix updated.
- Hidden coupling: the Super Admin limits page must keep saying which limits are enforced.

## 7. What is not proposed
No enforcement is turned on by this document; no data is deleted; no billing; no change to the Super Admin API.

## 8. Phase 1 as implemented (employee limit)
- **Where:** `createEmployee` in `backend/src/modules/employees/employees.service.ts`, inside the existing tenant transaction, after the organization advisory lock and the input checks (duplicate email/code) and before the inserts. No other operation consults the limit (editing and deactivating are unchanged; there is no reactivation path in the API, so decision 4 needed no code).
- **Rule:** the organization's current subscription (`trial`, `active` or `suspended`; at most one) is read together with the number of **active** employees. No subscription = unlimited; `max_employees` NULL = unlimited; otherwise a new employee is refused when `active >= max_employees` (a limit of 0 blocks all). Lowering a limit below the headcount deletes and hides nothing; it only blocks new employees.
- **Answer:** HTTP 409, code `LIMIT_EXCEEDED`, message "Your plan's employee limit has been reached. Please contact your platform administrator." (a fixed text; it does not include the number). The company admin's employee page already shows the server message for a 409, so no frontend code change was needed.
- **Fail closed:** an unreadable or inconsistent subscription answer (non-numeric, negative, missing count, more than one row) is treated as unexpected data and answered as "unavailable"; nothing is inserted.
- **Privileges:** none added. The tenant role already had read-only `SELECT` on `organization_subscriptions` (migration 012, "Subscription info: read-only for tenants"), under forced RLS: a tenant sees only its own organization's row. No migration was needed or written.
- **Super Admin pages:** the AI Limits notice now says that only the employee limit is enforced today.
- **Not enforced (unchanged):** storage, audio minutes, AI analyses, reports, retention. Phase 2 (storage at upload) needs its own approval.
- **Tests:** unit tests for the service (below/at/over/zero/NULL/unreadable, ordering, same transaction, update unaffected), the 409 route mapping, and real-PostgreSQL integration tests (own-organization read through RLS, refuse at the limit, allow below it, **concurrent creates with room for one: exactly one succeeds**, lowering below the headcount, NULL = unlimited) run by the disposable rehearsal.

## 9. Phase 2 as implemented (storage limit at upload)
- **Where:** `reserveRecording` in `backend/src/modules/recordings/recordings.service.ts`, inside the tenant transaction that reserves the upload row, after the input checks (uploader, category, product, duplicate) and before the insert. Nothing is stored in RustFS and no row is created when the upload is refused.
- **Rule:** refused when `bytes in use + this file > storage_limit_bytes`; a file that exactly fills the limit is allowed. "In use" = recordings not deleted that are `uploaded`, plus `uploading` rows younger than 30 minutes (space held by uploads in progress; a crashed upload stops holding space after 30 minutes). Failed uploads (their object is removed) and deleted recordings do not count. No subscription or a NULL limit = unlimited.
- **Concurrency:** an organization **without** a limit takes no lock and sees no change. With a limit, the organization's uploads are checked one at a time (a transaction advisory lock `recordings.write:<organization>`), and the usage is read again under the lock, so two uploads cannot both pass the same remaining space. The lock is held only while the row is reserved, not during the file transfer.
- **Answer:** HTTP 409, code `LIMIT_EXCEEDED`, "Your plan's storage limit has been reached. Please contact your platform administrator." The upload page already shows server messages for a 409.
- **Fail closed:** a non-numeric, negative or missing value, or more than one subscription row, refuses the upload (unexpected data, answered as unavailable). Sizes are compared as exact integers (BIGINT), not floating point.
- **Privileges:** none added (the tenant role already reads its own subscription row).
- **Tests:** unit tests (unlimited, exact fit, over, already over, limit 0, re-read under the lock, huge values, unreadable data, duplicate reported first, what counts), the 409 route mapping, and real-PostgreSQL integration tests (room/exact fit/refusal, **three concurrent uploads with room for one: exactly one succeeds**, failed uploads not counted, lowering below the usage deletes nothing, NULL = unlimited).
- **Known limit of the check:** the file size is the size received by the server for this upload; the check does not account for compression or for objects deleted outside the application.

## 10. Phase 3 findings (approved, but nothing buildable yet)
| Limit | Finding (from this working tree) | Result |
|---|---|---|
| `monthly_audio_minutes` | **Nothing records a recording's duration.** The upload statement does not set `duration_seconds`, the history API returns `durationSeconds: null` as a literal, and no audio-parsing code exists. Every recording therefore has a NULL duration. | **Cannot be enforced.** It also means the "audio minutes" shown on Platform Analytics, the dashboard and Organization Usage (after the D4 change) are always 0; they are not a measurement yet. |
| `monthly_ai_analyses` | no AI analysis feature exists; nothing records usage | cannot be enforced |
| `monthly_reports` | no report feature exists | cannot be enforced |
| `retention_days` | no retention or deletion job exists. Enforcing it means **permanently deleting recordings and their stored audio**, which is irreversible | **not built:** needs an explicit deletion policy (what is deleted, grace period, who is told, backups), a dry-run mode and a separate approval |
No code was written for Phase 3 because any enforcement would act on numbers that do not exist. Prerequisites, in order: (1) record the duration at upload (read it from the audio file, with tests), (2) then audio-minute accounting and enforcement, (3) a deletion policy before any retention job, (4) AI analyses and reports only when those features exist.

## 11. Phase 3, step 1: recording duration, and honest audio labels (implemented)
- **Duration is now measured at upload.** `backend/src/storage/audio-duration.ts` reads the length from the file itself, with no new dependency: WAV (data size / byte rate), M4A (movie header), MP3 (every Layer III frame is walked, ID3v2 skipped) and AAC in ADTS framing (every frame is walked). ADIF AAC streams are not measured. The upload controller measures the temporary file and passes the result to the service, which stores it in `call_recordings.duration_seconds` (NUMERIC(10,3)) with the reserved row.
- **A duration that cannot be measured is stored as NULL and never blocks an upload.** The reader never throws; results that are not positive or exceed 100 hours are treated as unknown. The length is a measurement of the file, not a security control.
- **Recordings uploaded before this change have no duration** (NULL) and stay that way: nothing is back-filled.
- **Platform reporting is honest about the gap:** the overview and the usage list now also return how many recordings of the month have no known length (`recordingsWithoutDurationThisMonth`, `recordingsWithoutDuration`). The pages show "Not tracked yet" when no recording of that scope has a known length, and "N min (+K without length)" when only some do.
- **Audio-minute enforcement (limit `monthly_audio_minutes`) is still NOT built.** It becomes possible once durations exist for the recordings it should count; the first month after this change will mix measured and unmeasured recordings. Next step: a separate approval and design for the rule (when the minutes are added, what happens to recordings without a length).
- AI analyses, reports and retention are unchanged (section 10). The retention proposal is in `docs/SUPER_ADMIN/retention-deletion-policy.md`.
