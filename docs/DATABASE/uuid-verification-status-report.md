# UUID/BIGINT verification — status report and gate register (2026-11-29)

**Overall: NOT COMPLETE.** G2 real-source verification PENDING (disposable rehearsal passed), G5 NOT STARTED, G6 PENDING. Nothing below was obtained by connecting to a real database from this session; every real-database result was produced by the database operator and read as a file.

## 1. Gate register
The gates are **not defined in any repository document** (see discrepancy 1). This register is reconstructed from the last version of the verification plan in the working session and **must be confirmed by the owner**.

| Gate | Meaning | Status | Evidence |
|---|---|---|---|
| G0 | Reviewed scripts, harness, manifests and injection files saved as files | DONE | `database/verification/uuid_rehearsal/`, `.../g2_*`, `.../g5_real_data/` |
| G1 | Script A (catalog) run live as `m1s_auditor`, read-only | **DONE** (operator-supplied) | `evidence/g2_real_schema_only/live_catalog/l20261129054932/` — 27 PASS, 3 INFO, 0 FAIL, Z99 PASS |
| G2 | A real-source **schema-only dump**, validated in a disposable restore | **PENDING** — not BLOCKED on decisions any more, but no dump exists; the disposable identity/dump rehearsal **PASSED** (`evidence/g2_dump_identity/g2manual1`, 113/113 stages) and the dump procedure is proven; the **real-source** dump itself still has to be taken by the owner with an already-authorized account. `m1s_auditor` still lacks SELECT on 16 tables and 13 sequences (operator-reported preflight P09/P10); the rehearsal does **not** change live permissions. See §3a. |
| G3 | Docker resources for the throwaway instance | DONE | every rehearsal; Docker volume list unchanged |
| G4 | Rehearsal matrix and golden CHECK hashes on the throwaway instance | DONE | `evidence/uuid_rehearsal/r20261129050914` (99/99, validator ok) |
| G5 | Real-source data verification (the data checks D00–D43) | **NOT STARTED** | needs the owner's approval of the exact method (`g5-data-verification-procedure.md`) |
| G6 | Owner's written acceptance of the historical limitations | **PENDING** | `g6-owner-acceptance-record.md` (unsigned); request in `g6-owner-decision-request.md` |

## 2. Discrepancies found
1. **No authoritative gate definition in the repo.** The G0–G6 lists exist only in the session transcript, and they differ between versions (an earlier version made G5 "accept the limitations in writing" and G6 "final report"; the last version used above). `database/README.md` line 247 also mentions a "G3" that is a different thing (an application connection check). Action: the owner confirms the register above, then it is kept in this file.
2. **Correction of my earlier report.** My earlier gate table (`phase-a-audit-report.md` context) listed "G0, G1, G3, G4: passed in the disposable rehearsal". G1 (Script A live as `m1s_auditor`) had **not** been done at that time; it was completed later (the live catalog run above). Treat G1 as done only from `l20261129054932`.
3. `uuid-verification-real-source-procedure.md` describes G2 as "a dump identity" and a dump-with-data procedure; the owner has since scoped G2 to a schema-only dump taken with an existing account. That document's section 2 (new dump identity) is superseded for G2 by `g2-schema-only-operator-runbook.md` and `g2-database-owner-instructions.md`; its data-dump procedure is only one of two G5 methods (`g5-data-verification-procedure.md`).
4. The G6 record said G5 had "not been run"; it now cites the live catalog evidence (updated earlier today).
5. The operator's P09/P10 preflight result is **operator-reported**; the output file is not in the repository.

## 3. Evidence index (all paths verified to exist)
- Rehearsal: `evidence/uuid_rehearsal/r20261129050914` (final); earlier runs carry INVALID/SUPERSEDED labels. `evidence/platform_rehearsal/p20261129051809` (final, Super Admin layer).
- Live catalog (operator-supplied): `evidence/g2_real_schema_only/live_catalog/l20261129054932/` — output SHA-256 `b6ff2355e4b691a6a4433e5ee026766c23fd611e3d0c83f99282e0fd88c6c187`.
- Dump-identity proof (disposable): `evidence/g2_dump_identity/g20261129052410`; auditor-role probe (disposable): `evidence/g2_auditor_probe/a20261129054319`.

### 3a. G2 disposable identity/dump rehearsal `g2manual1` — PASS (latest run)
`evidence/g2_dump_identity/g2manual1/` (manifest.jsonl, plan.json, summary.json, stages/; verified by Claude against the files, not from a narrative). Disposable PostgreSQL environment only — container created and destroyed by the run, loopback port, no real source touched.
- **113 stages passed, 0 failures; validator clean** (`summary.json`: `validator_ok: true`, `failed_stages: []`).
- Baseline: migrations 001–017 plus the synthetic seed on a throwaway instance (16 tables, 13 sequences; migrations 018/019 deliberately not applied).
- Two dump identities tested separately: `g2_dump_schema` (**no BYPASSRLS**) and `g2_dump_data` (direct `BYPASSRLS`); a third expired-credential role was refused login as expected (`password authentication failed`).
- Privilege-matrix verdicts: both roles hold SELECT on all tables/sequences, zero write privileges anywhere, no owned objects, no memberships, not super/createdb/createrole/replication; only the data role has `bypassrls: true`. RLS verified **active** for the schema-only role on the five tenant tables and inactive for the data role.
- **30 prohibited-operation probes** (15 per role: insert/update/delete/truncate, DDL, CREATE ROLE, ALTER ROLE self, `SET ROLE postgres`, `COPY ... TO PROGRAM`, DROP DATABASE) all denied with permission errors; a row-count+hash snapshot proved the data unchanged afterwards.
- Two consecutive schema-only dumps by the non-BYPASSRLS role were **byte-identical**: SHA-256 `987b8e0ab8f57bc15ecc20d78ba44299dc5557d3d4a58f4e54a5a19c90fb9fa8` (123,767 bytes, `summary.json` / `stages/DUMP.sha256.out`). TOC contained **zero TABLE DATA entries**; restored cleanly into a throwaway clone (16 tables, 0 rows).
- The data dump (BYPASSRLS role) restored across pre-data/data/post-data with an exact row-count and hash match on 11 non-empty tables (5 excluded as empty); the same attempt by the schema-only role was refused with `row-level security`.
- Cleanup verified: roles dropped, ACL hash restored (`before_sha256 == after_sha256`), container removed, docker volume count unchanged (26 → 26).

**This rehearsal proves the dump procedure and identities, not the real source. G2 real-source verification stays PENDING** (§1) until the owner takes the real schema-only dump per `g2-database-owner-instructions.md` and the validator reports `complete: true`.
- Tool test runs on synthetic fixtures are labelled `NOT_REAL_SOURCE_EVIDENCE.txt` (`evidence/g2_real_schema_only/sfx*`, `evidence/g5_real_data/g5t*`).

## 4. Safety review of the validators (code review + tests)
- `validate_schema_dump.mjs` never connects to any source: it reads a file and talks only to `127.0.0.1:56436`, a container **it creates in the same run**, after a sentinel-database and label check; the restore target is the fixed name `clone_g2s` inside that container. It refuses to restore if the hash, archive format, header, data-free check or preflight fails (tested: wrong hash stops before any restore). If the port is already in use it aborts.
- `run_script_b_live.ps1` refuses `-Database ai_call_intelligence`; Script B is `BEGIN READ ONLY`, has no write statement, and selects counts and check identifiers only (grep-verified: no `password_hash`, `email` or `phone`).
- `validate_script_b_live.mjs` is offline, accepts the result only if D01 passed, every check equals its expectation, Z99 is PASS, the stage is `final` on a primary server and the row counts are identical before/after. Tested on real rehearsal output (accepted) and on four altered copies (all rejected, each for the right reason).

## 5. Approvals and external evidence still needed
| Need | From | Document |
|---|---|---|
| Owner confirms the gate register | owner | this file |
| G6 written acceptance | **database owner** | `g6-owner-decision-request.md` |
| G2 dump taken with the owner's own account | **database owner** | `g2-database-owner-instructions.md` |
| G5 method and scope approved; run by the data owner | **database owner** + you | `g5-data-verification-procedure.md` |
