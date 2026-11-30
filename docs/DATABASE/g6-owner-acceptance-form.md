# G6 — Owner acceptance form: historical limitations of migrations 015–017

To be completed **by the database owner of `ai_call_m1_scratch` only**. Leave nothing blank except where a field truly does not apply ("NOT ACCEPT" cases: mark the remaining fields as not applicable). Nothing on this form is pre-filled; Claude does not sign for the owner and silence is not acceptance.

This form is the response to `docs/DATABASE/g6-owner-decision-request.md`; the answer is then transcribed exactly into section 7 of `docs/DATABASE/g6-owner-acceptance-record.md`. Background facts: `docs/DATABASE/g6-owner-acceptance-record.md` sections 1–2 and `docs/DATABASE/uuid-migration-limitations-and-findings.md`.

## 1. Decision (mark exactly one)

☐ **ACCEPT** — the two historical limitations in section 2 are accepted as permanent, documented limitations.

☐ **NOT ACCEPT** — the acceptance is refused. State the reason below. (Result: G6 stays PENDING/BLOCKED for a separately agreed resolution; no gate is closed by a rejection.)

## 2. Limitations explicitly acknowledged (required for ACCEPT)

Initial each line to confirm you have read and accept it as stated:

\_\_\_ 1. **Historical migration execution identities cannot be independently established.** The ownership observed on `ai_call_m1_scratch` (three sync trigger functions owned by `postgres`, tables by `m1s_migrator`) is consistent with a superuser having run migrations 016/017, but nothing records who executed migrations 015–017, and it cannot be proven from the database.

\_\_\_ 2. **The historical application-stop precondition cannot be independently established.** Migration 017 requires that the application was stopped while it ran; nothing records whether that happened. Writes made during a missed stop could not be detected afterwards.

These limitations are permanently documented in `docs/DATABASE/uuid-migration-limitations-and-findings.md`.

## 3. Scope of acceptance (required for ACCEPT)

☐ Acceptance applies **BEFORE** the real-source data verification (G5). _Note: this covers only the facts stated above; if G5 later finds something new, reconfirmation will be requested._

☐ Acceptance applies **AFTER** the real-source data verification (G5). _Note: G6 can only be recorded complete once G5 evidence exists and is reviewed._

## 4. Conditions or reservations (optional)

State any conditions, reservations or additional requirements attached to this decision (or write "none"):

&nbsp;

&nbsp;

## 5. Owner identification and approval

| Field                                                                  | Entry |
| ---------------------------------------------------------------------- | ----- |
| Decision (ACCEPT / NOT ACCEPT)                                         |       |
| Owner's full name                                                      |       |
| Owner's role                                                           |       |
| Decision date (YYYY-MM-DD)                                             |       |
| Approval channel and reference (ticket number, e-mail id, signed note) |       |
| Owner's signature or equivalent verifiable written approval            |       |

## 6. What this acceptance does not cover

It does not approve any database change, any dump, any data access, the real-source data verification (G5), migrations 018/019, or D8 provisioning. Each of those needs its own separate approval. It changes no gate status other than G6.
