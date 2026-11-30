# Decision request to the database owner — G6: accept two historical limitations

**To:** the owner of the `ai_call_m1_scratch` database.   **Status:** waiting for your written answer. Nothing has been accepted on your behalf.

## What happened, in plain words
Earlier, three database changes (called migrations 015, 016 and 017) turned the employee identifiers from numbers into UUIDs. We now can prove, with a read-only check, that the database **looks exactly as designed** (27 of 27 structural checks pass; evidence `evidence/g2_real_schema_only/live_catalog/l20261129054932/`). We also found that three helper functions are owned by the administrator account `postgres`, and the tables by `m1s_migrator`. In our practice run on a throwaway copy, that exact arrangement appears when a superuser runs migrations 016 and 017.

## The two things nobody can prove now
1. **Who actually ran migrations 015–017.** The ownership fits "a superuser ran 016 and 017", but nothing recorded it. We will never be able to prove it from the database.
2. **Whether the application was switched off while migration 017 ran.** The migration requires it, but nothing recorded it. If the application had been writing during that moment, those writes could not be detected afterwards.

## What this means
- We found **no defect and no security problem**: the helper functions run with the rights of whoever uses them, so the owner being `postgres` gives them no extra power.
- The only practical effect: undoing migration 017 later would need a specific, time-limited administrator account (the normal migration account would fail safely).
- These two unknowns stay documented permanently in `docs/DATABASE/uuid-migration-limitations-and-findings.md`.

## The decision we need from you
Please answer in writing (e-mail, ticket or signed note) either:
- **ACCEPT**: "I, ‹name›, ‹role›, accept that (1) the identity that executed migrations 015–017 on `ai_call_m1_scratch` and (2) whether the application was stopped during the migration window cannot be independently established, and I accept these as permanent documented limitations. This acceptance applies ‹before / after› the real-source data verification (G5) and covers the evidence referenced in `docs/DATABASE/g6-owner-acceptance-record.md` ‹date›.", or
- **NOT ACCEPT**, with your reason.

## What we need to record the answer
Your name and role, the date, the channel and a reference (ticket or e-mail id), and whether it is given **before** or **after** G5. If given before G5 and G5 later finds something new, you will be asked to confirm again.

## What this acceptance does not cover
It does not approve any database change, any dump, any data access or the real-source data verification (G5); each of those needs its own separate approval.

## Where it is recorded
After you answer, tell us the source and date and we record them in `g6-owner-acceptance-record.md` section 7 exactly as given. G6 becomes COMPLETE only then. We do not fill those fields ourselves.
