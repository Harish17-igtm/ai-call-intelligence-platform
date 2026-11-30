# Super Admin — eight-page frontend and backend API verification audit (2026-11-29)

**Type: read-only audit. No code, test, migration, SQL, database, role or environment file was changed, and no database was connected to.**
Method: source tracing of every page down to the SQL, plus the safe checks listed in section 5. **No browser run was performed**, so browser behavior (rendering, layout, keyboard use, focus) is **NOT VERIFIED** everywhere; section 9 is the checklist for that.
Related, pre-existing: `docs/DATABASE/super-admin-readiness-report.md` (database readiness; not edited), `docs/SECURITY/platform-endpoint-permission-matrix.md`.

## Verdict in one paragraph
All eight pages are real, guarded and connected to real backend endpoints; none is a placeholder. The backend enforces platform authentication and the least-privilege actor model on every platform route, and I found **no P0 issue**. But the audit found **one P1** (two pages display usage numbers read from a table that nothing in the application ever writes, so they are always 0), several **P2** issues (a mock page and a false footnote in the Super Admin sidebar, a tooling failure, unimplemented features) and some P3 polish items. Nothing has been proven in a browser.

## 1. Eight-page inventory
Directory `frontend/src/app/(app)/super-admin/` contains exactly eight pages. All are wrapped by `SuperAdminPageGuard` (`components/super-admin/placeholder-page.tsx`), which keeps the data components, and therefore every API call, from existing for a non-Super-Admin.

| # | Route | Source | Services / calls | Interactions | Existing tests |
|---|---|---|---|---|---|
| 1 | `/super-admin/analytics` | `analytics/page.tsx` | `platformApi.overview` | retry only | `super-admin-pages.test.tsx` (load, error+retry, data, tenant redirect) |
| 2 | `/super-admin/company-accounts` | `company-accounts/page.tsx` | `organizations`, `organization(id)`, `companyAdmins`, `setOrganizationStatus`, `setCompanyAdminStatus` | tabs, search, status filter, pagination, detail modal, suspend/activate with required reason | page tests + sensitive-action tests (reason required, failure keeps dialog open) |
| 3 | `/super-admin/subscription-plans` | `subscription-plans/page.tsx` | `plans`, `createPlan`, `updatePlan` | create/edit/retire dialog with validation | page tests + create-plan test |
| 4 | `/super-admin/organization-usage` | `organization-usage/page.tsx` | `usage` | month picker, pagination | page tests |
| 5 | `/super-admin/ai-limits` | `ai-limits/page.tsx` | `aiLimits`, `updateLimits` | edit-limits dialog (validation, required reason), pagination | page tests + limits test; `limits-form.test.ts` |
| 6 | `/super-admin/audit-logs` | `audit-logs/page.tsx` | `auditLogs` | action filter, organization-id filter, pagination | page tests |
| 7 | `/super-admin/platform-settings` | `platform-settings/page.tsx` | `settings` | retry only (read-only) | page tests |
| 8 | `/super-admin/profile` | `profile/page.tsx` | none directly; reads the in-memory session | sign out | **none** |

Shared: `components/super-admin/kit.tsx` (`useRemote` with stale-response protection, `Pager`, `ReasonDialog`, `StatusBadge`, `Stat`, `Notice`), `limits-form.tsx`, `services/platform.ts` (the API client; every response shape-checked), `services/auth.ts` (`authorizedRequest`: platform token from memory, a 401 ends the session).
**Related pages that are not among the eight:** `/dashboard` renders `SuperAdminDashboard` for a Super Admin (live `overview` + `auditLogs`); `/organizations` is a **mock** page (section 6).

## 2. Frontend → backend mapping (every link traced; all exist)
| Frontend call | HTTP | Backend route → handler → repository | Notes |
|---|---|---|---|
| `overview()` | GET `/api/platform/overview` | `overviewHandler` → `getOverview` | 2 SQL statements, one transaction |
| `organizations(p)` | GET `/api/platform/organizations?page&pageSize&q&status` | `listOrganizationsHandler` → `listOrganizations` | strict zod query; `ILIKE … ESCAPE` with escaped term; bound parameters |
| `organization(id)` | GET `/api/platform/organizations/:id` | `getOrganizationHandler` → `getOrganization` | 404 when missing |
| `setOrganizationStatus` | PATCH `…/organizations/:id/status` `{status, reason}` | `changeOrganizationStatusHandler` → `changeOrganizationStatus` | `FOR UPDATE`, 409 if unchanged, audit row in the same transaction |
| `companyAdmins(p)` | GET `/api/platform/company-admins` | `listCompanyAdminsHandler` → `listCompanyAdmins` | |
| `setCompanyAdminStatus` | PATCH `…/company-admins/:userId/status` | `changeCompanyAdminStatusHandler` → `changeCompanyAdminStatus` | restricted to `COMPANY_ADMIN` rows |
| `plans()` | GET `/api/platform/subscription-plans` | `listPlansHandler` → `listPlans` | |
| `createPlan` / `updatePlan` | POST / PATCH `…/subscription-plans[/:planId]` | `createPlanHandler`, `updatePlanHandler` | 409 on duplicate code; audited |
| `aiLimits(p)` | GET `/api/platform/ai-limits` | `listAiLimitsHandler` → `listAiLimits` | |
| `updateLimits` | PUT `…/organizations/:id/subscription/limits` | `updateLimitsHandler` → `updateSubscriptionLimits` | reason required; before/after audited |
| `usage(p)` | GET `/api/platform/usage?month` | `usageHandler` → `getUsage` | |
| `auditLogs(p)` | GET `/api/platform/audit-logs` | `listAuditLogsHandler` → `listAuditLogs` | `details`, IP and user agent are not returned |
| `settings()` | GET `/api/platform/settings` | `settingsHandler` (static text) | no DB, no environment values |
| `loadCurrentUser` (layout) | GET `/api/platform/auth/me` | `platformMeHandler` | |
| sign in | POST `/api/auth/login` with `organizationCode: null` | `loginHandler` → `authenticatePlatformAccount` | a second entry exists: POST `/api/platform/auth/login` (unused by the UI) |
Checks 1–5 (existence, method, parameters, body, response shape): **no mismatch found** by source comparison (client `shape()` checks match the repository's output fields; limit payload types match the zod schema; the storage limit goes up as a number and comes back as a string, and both sides handle it). **Orphans:** no backend platform endpoint is unused and no frontend call targets a missing endpoint.

## 3. Authentication and authorization audit
| Requirement | Result | Evidence |
|---|---|---|
| Platform auth separate from tenant auth | **PASS (tests + source)** | own secret, issuer and audience (`platform-token.service.ts` vs `token.service.ts`, tenant audience must be a single string); own login limiter |
| Tenant token rejected on platform routes | **PASS (executed)** | `platform.routes.test.ts`: "rejects a TENANT token on every platform route" |
| Platform token rejected on tenant routes | **PASS (executed)** | same file: "rejects a PLATFORM token on tenant-only routes" |
| Unauthenticated rejected | **PASS (executed)** | "rejects a request with no token… touching no database" |
| Account re-checked in the database each request | **PASS (source + test)** | `authenticatePlatform` selects the user, requires SUPER_ADMIN, no organization, `active`; tests for a deleted or suspended account |
| Actor cannot be chosen by the client | **PASS (executed)** | `getVerifiedPlatformActor`; strict schemas reject an actor/user id in a body; import-boundary test limits who may open a platform transaction |
| Backend, not UI, enforces access | **PASS** | `router.use(authenticatePlatform)` covers every `/api/platform` route; the frontend guard is documented as UX only; API-level rejection tests above |
| Least-privilege database access, audit in the same transaction | **PASS (source; real-PG evidence is prior, not re-run)** | D9/D10; `evidence/platform_rehearsal/p20261129051809` (37/37 integration, H01–H17 HTTP) |
| Rate limiting fails closed | **PASS (executed)** | platform limiter unit tests incl. the NaN regression; store errors give 503, never "allowed" |
| Suspending an organization or user affects tenant sign-in | **PASS (source)** | `login.service.ts` evaluates user and organization status after the password check |
Observations (not defects): the tenant login limiter on `/api/auth/login` is per-process memory (documented in `auth.routes.ts`); the platform branch has its own Redis-backed limiter. `GET /api/platform/audit-logs` lets a Super Admin see audit entries of every tenant (without details/IP/agent); this follows the D9 matrix, the owner should confirm it is intended.
I did not attempt privilege escalation or use another account.

## 4. Page-by-page matrix
Classification of data source: LIVE_API / MOCK_DATA / STATIC_UI / PLACEHOLDER / UNVERIFIED. "Functional" is **never PASS on source alone**; PASS here means the executed jsdom tests plus backend route tests cover it, with browser behavior still NOT VERIFIED.

| Page | Route | API connection | Backend endpoint | Real DB data | Auth / permission | Loading / error states | Functional status |
|---|---|---|---|---|---|---|---|
| Analytics | `/super-admin/analytics` | LIVE_API | `GET /overview` — exists | yes (aggregates) | PASS | PASS (tested) | **PARTIAL**: current totals only; trend charts **NOT IMPLEMENTED** (the page says so) |
| Company Accounts | `/super-admin/company-accounts` | LIVE_API | list/detail/status endpoints — exist | yes | PASS | PASS (tested) | **PARTIAL**: review, search, filter, pagination, suspend/activate work in tests; creating organizations and company admins **NOT IMPLEMENTED** |
| Subscription Plans | `/super-admin/subscription-plans` | LIVE_API | plans GET/POST/PATCH — exist | yes | PASS | PASS (tested) | **PARTIAL**: create/edit/retire tested; assigning a plan to an organization **NOT IMPLEMENTED** |
| Organization Usage | `/super-admin/organization-usage` | LIVE_API | `GET /usage` — exists | **partly**: employees, storage, recordings are real; **audio minutes and AI analyses read `usage_logs`, which nothing writes** | PASS | PASS (tested) | **PARTIAL** (see defect D1) |
| AI Limits | `/super-admin/ai-limits` | LIVE_API | `GET /ai-limits`, `PUT …/subscription/limits` — exist | limits real; **"used this month" reads the unwritten `usage_logs`** | PASS | PASS (tested) | **PARTIAL**: limits are stored and audited, **not enforced anywhere** (no code reads them outside the platform module); used-count always 0 (D1) |
| Audit Logs | `/super-admin/audit-logs` | LIVE_API | `GET /audit-logs` — exists | yes | PASS | PASS (tested) | **PASS** (filters and pagination exercised through the API tests; sorting is fixed newest-first, no sort control) |
| Platform Settings | `/super-admin/platform-settings` | LIVE_API, but the content is **fixed server text**, not database data | `GET /settings` — exists | no (by design) | PASS | PASS (tested) | **PARTIAL**: read-only; editing and persistence **NOT IMPLEMENTED** (no settings table) |
| Profile | `/super-admin/profile` | indirect: in-memory session filled by `GET /platform/auth/me` through the layout | `GET /platform/auth/me` — exists | yes (identity) | PASS | no loading state (shows "—" until loaded) | **NOT VERIFIED**: no test covers this page |
| *(extra)* Dashboard | `/dashboard` (Super Admin view) | LIVE_API (`overview`, `auditLogs`) | exist | yes | PASS | PASS (tested) | PASS for what it shows |
| *(extra)* Organizations | `/organizations` | **MOCK_DATA** | none | no | route guard only | n/a | **PREVIEW** (labelled "sample data"; create/edit not saved) |

## 5. Test coverage and execution (run today, no database involved)
| Check | Command | Result |
|---|---|---|
| Frontend typecheck | `npm run typecheck` | exit 0 |
| Frontend lint | `npm run lint` | exit 0 |
| Frontend tests | `npx vitest run` | **52 passed, 0 failed, but the command exits with code 1** (defect D5: the empty root `package.json`) |
| Backend typecheck | `npm run typecheck` | exit 0 |
| Backend unit tests | `npx vitest run --pool=vmThreads tests/unit` | 44 files, **1274 passed**, exit 0 |
**Not run, with reasons:** backend integration tests (opt-in, need a disposable PostgreSQL; I did not start one for an audit); browser tests (no browser available/authorized). The prior disposable-database evidence is cited, not re-run: `evidence/platform_rehearsal/p20261129051809` (37/37 integration, H01–H17 HTTP with real Redis). I did not edit any test.
Coverage gaps: no test for the Profile page; no test for the `/organizations` mock page; filter and pagination changes are not asserted at the page level (only through the API tests); no browser/e2e test; nothing tests keyboard navigation or responsive layout.

## 6. Mock, static and placeholder findings
- **MOCK_DATA:** `frontend/src/app/(app)/organizations/page.tsx` renders `mocks/data.ts` organizations with non-persistent create/edit forms (clearly labelled "Preview only"). **It is linked from the Super Admin sidebar** (`components/layout/sidebar.tsx:54`, label "Organizations") right above the live pages.
- **Stale text:** the Super Admin sidebar footer still says "Platform sections are interface previews. Platform data and settings are not connected." (`sidebar.tsx` ~line 147), which is false now.
- **Dead code:** `SuperAdminPlaceholderPage` (and its default notice "Data unavailable — platform API not implemented.") in `placeholder-page.tsx` is exported but unused.
- **STATIC content served by the API:** `GET /settings` returns fixed text; the page labels it as such.
- **Fake-success risk:** none found; error states show the error and never substitute figures.

## 7. Missing functionality (do not treat a visible page as proof)
| Feature | Status |
|---|---|
| Dashboard statistics | implemented (live, current totals) |
| Organization list and details | implemented (list, search, filter, detail modal) |
| Subscription and plan display | implemented; **assignment of a plan to an organization: NOT IMPLEMENTED** |
| Usage and limits | limits editable and audited; **enforcement NOT IMPLEMENTED**; **audio/AI usage counters NOT populated** (D1) |
| Audit logs | implemented |
| Platform settings | read-only; **editable/persistent settings NOT IMPLEMENTED** |
| Super Admin profile | read-only; sign out clears the in-tab token only (not revoked server-side, documented) |
| Organization creation | **NOT IMPLEMENTED** (endpoint and UI absent, stated on the page) |
| Company Admin creation | **NOT IMPLEMENTED** |
| Employee and recording item-level access | **NOT IMPLEMENTED** (by design) |
| Trend charts | **NOT IMPLEMENTED** (no historical snapshots stored) |

## 8. Prioritized defects
No separate approval is needed for the label/text fixes; items marked "approval" change data flows, tooling files or product scope.

| ID | Pri | Where | Problem and evidence | Impact | Recommended fix | Approval |
|---|---|---|---|---|---|---|
| D1 | **P1** | `backend/src/modules/platform/platform.repository.ts` (`USAGE_LIST_SQL` lines 323–324, `AI_LIMITS_LIST_SQL` line 278); pages `organization-usage/page.tsx`, `ai-limits/page.tsx` | "Audio minutes", "AI analyses" and "AI analyses used this month" read `public.usage_logs`. A search of `backend/src` and `database/` finds **no statement that inserts into `usage_logs`** (only the integration test seeds it). | These numbers are always 0 in real operation, indistinguishable from "no usage"; the AI-limits page also shows a limit next to a meaningless counter | Short term: label the columns "not tracked yet" or derive audio minutes from recordings as the overview does; real fix: the recording/AI processing must write `usage_logs` | **approval** for the pipeline change; none for labels |
| D2 | P2 | `frontend/src/components/layout/sidebar.tsx:54`; `organizations/page.tsx` | Super Admin sidebar links to a mock organizations page next to live ones | Admins may read sample data as real; duplicate of Company Accounts | Remove the link or redirect `/organizations` to `/super-admin/company-accounts` | no |
| D3 | P2 | `sidebar.tsx` (~147) | Footer text says platform data is not connected | Contradicts the live pages | Replace with accurate text | no |
| D4 | P2 | `analytics/page.tsx` vs `organization-usage/page.tsx` | Audio minutes come from `call_recordings.duration_seconds` on Analytics (and the dashboard) but from `usage_logs` on Usage | Two pages can disagree for the same month | One definition, documented | no |
| D5 | P2 | `C:\Ai-call\package.json` (tracked, **0 bytes**, dated 2026-11-21) | Vitest's dependency check reads it and fails ("Invalid package config … Unexpected end of JSON input", "MISSING DEPENDENCY jsdom") so `npx vitest run` exits 1 although 52 tests pass; any Node call from the repo root also throws `ERR_INVALID_PACKAGE_CONFIG` | A CI step that checks the exit code would fail; confusing messages | Delete the empty file or give it valid JSON (`{}`) | **approval** (pre-existing user file) |
| D6 | P2 | repo-wide | Limits (employees, audio, storage, AI, reports, retention) are stored and audited but nothing enforces them; features in section 7 are absent | The limits page can suggest control it does not have (a notice on the page says enforcement is not active) | Design and approve an enforcement phase; keep the notice | **approval** |
| D7 | P3 | `company-accounts/page.tsx` `OrganizationDetailModal` + `kit.tsx` `useRemote` | `useRemote` keeps the previous data while a new request loads, so opening a second organization briefly shows the first one's name and details | Momentary wrong content | Clear data when the key changes | no |
| D8 | P3 | `company-accounts/page.tsx` tabs | `role="tab"` buttons without `tabpanel`, `aria-controls` or arrow-key navigation | Keyboard/screen-reader users | Complete the tabs pattern or use plain buttons | no |
| D9 | P3 | `company-accounts`, `audit-logs` | Every keystroke in search/organization-id sends a request (no debounce); older replies are ignored correctly | Extra load only | Debounce | no |
| D10 | P3 | all list pages | No sort controls (fixed server order) | Limitation | Add if required | no |
| D11 | P3 | `services/platform.ts` `errorMessage` | Shows the server message for every status, unlike `describeRequestError` | Texts are safe (server-written) but inconsistent | Reuse the status mapping | no |
| D12 | P3 | `organization-usage/page.tsx` | Default month is the UTC month (`toISOString`), the browser may be in another zone | Edge case at month boundaries | Show the zone or default consistently | no |
| D13 | P3 | `(app)/layout.tsx` comment, `placeholder-page.tsx` | Comment says `GET /api/auth/me` (Super Admin uses `/api/platform/auth/me`); unused placeholder component | Documentation drift, dead code | Tidy | no |
| D14 | P3 | `profile/page.tsx` | No test; shows "—" until the profile loads; two login entry points exist | Coverage gap | Add a test | no |

## 9. Manual browser acceptance checklist (NOT performed)
**Safe to run (read-only, any Super Admin session on a non-production environment):**
1. Sign in on the single login page with an empty organization code as an authorized Super Admin; confirm the Super Admin dashboard appears.
2. Open each of the eight pages from the sidebar; confirm data appears, the loading state shows briefly, and the browser console has no errors.
3. Analytics/Dashboard: totals shown; compare with Organization Usage employees/storage for one organization.
4. Company Accounts: both tabs, search, status filter, pagination, the View dialog (open two organizations in turn to check D7).
5. Subscription Plans and AI Limits: open the dialogs, test field validation with bad values, **Cancel** (do not save).
6. Organization Usage: change the month; confirm audio/AI columns (expect 0 until D1 is resolved).
7. Audit Logs: each action filter, an invalid and a valid organization id, pagination.
8. Platform Settings and Profile: read-only content; Sign out returns to the login page; the back button must not reveal data.
9. Keyboard only (Tab, Enter, Esc) through a dialog and the tabs; narrow window (phone width) for horizontal scrolling and readable tables.
10. Tenant user check: sign in as a Company Admin; confirm the Super Admin links are absent, open `/super-admin/...` by URL and confirm the redirect with **no** `/api/platform/*` request in the Network tab.
11. Stop the backend and reload a page to see the error state and "Try again".
**Needs explicit authorization and controlled test data (they change data):** suspend/activate an organization or company admin, create/edit/retire a plan, change AI limits, session expiry after 15 minutes, rate limiting (repeated bad logins), a 401 after the token expires.
Record the date, tester, environment, browser and a screenshot for each item. None of these has been run.

## 10. Recommended implementation order
1. D2 + D3 (no data change): remove the mock link and fix the false footnote.
2. D1 short-term labels and D4 definition; decide the `usage_logs` pipeline (approval).
3. D5: fix the empty root `package.json` (approval) so test commands exit 0.
4. Browser acceptance on an approved non-production environment (needs the deployment approval first).
5. D7–D14 polish and a Profile test.
6. Design (not implement) organization/company-admin creation and plan assignment, then limit enforcement, then settings persistence and trend snapshots.

## 11. Explicit limitations of this audit
- **No browser testing**; layout, focus, keyboard and visual behavior are unverified.
- Page tests use a mocked service layer; real-database behavior is supported only by earlier disposable-PostgreSQL evidence that was **not re-run**.
- Integration tests were not run; no database was contacted.
- Findings come from reading the code in this working tree (which has many uncommitted changes); a different commit may differ.
- Security conclusions cover the platform router, middleware and repository read in full; other tenant modules were only sampled for the isolation questions asked.
