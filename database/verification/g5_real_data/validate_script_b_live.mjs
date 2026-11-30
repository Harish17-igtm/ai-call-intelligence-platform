#!/usr/bin/env node
// validate_script_b_live.mjs - OFFLINE validation of the output of run_script_b_live.ps1. Connects to nothing, reads only the files given.
//   node validate_script_b_live.mjs --csv script_b_live_output.csv --before counts_before.csv --after counts_after.csv --account <name> --operator <name or role> [--run-id <id>]
// "evidence_ok" is true only if: the identity gate D01 passed, every check equals its rehearsal expectation (all PASS; D10 and D43 INFO), Z99 is PASS,
// the stage is final on the primary server, and the five source row counts are identical before and after (the application was not writing).
// It writes evidence/g5_real_data/<run id>/. It never marks G5 complete: that needs the owner's acceptance of the evidence.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareChecks, extractChecks, mergeExpected, parseCsvRows } from '../uuid_rehearsal/harness/lib.mjs';
import { CONTROL_B_FINAL } from '../uuid_rehearsal/harness/cases.mjs';
const HERE = dirname(fileURLToPath(import.meta.url)); const ROOT = resolve(HERE, '..', '..', '..');
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const csv = arg('csv'); const before = arg('before'); const after = arg('after');
if (![csv, before, after].every((p) => p && existsSync(p))) { console.error('usage: --csv <file> --before <file> --after <file> --account <name> --operator <who> [--run-id <id>]'); process.exit(2); }
const runId = arg('run-id') ?? 'g5' + new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const text = (p) => readFileSync(p).toString('utf8').replace(/^﻿/, '');
const problems = []; let rows = [];
try { rows = extractChecks(text(csv)); } catch (e) { problems.push(`unreadable result: ${e.message}`); }
const run = parseCsvRows(text(csv)).find((r) => r[0] === 'RUN');   // RUN,database,run_as,session_as,server,in_recovery,stage,declared_source,declared_dump_sha256
const cmp = rows.length ? compareChecks(rows, mergeExpected(CONTROL_B_FINAL)) : { ok: false, rows: [] };
const mism = cmp.rows.filter((r) => !r.match);
const d01 = rows.find((r) => r.id === 'D01'); const z99 = rows.at(-1);
const cnt = (p) => { const r = parseCsvRows(text(p)).filter((x) => x.length > 1); return r.length === 2 ? Object.fromEntries(r[0].map((k, i) => [k, r[1][i]])) : null; };
const cb = cnt(before); const ca = cnt(after);
const sameCounts = Boolean(cb && ca && JSON.stringify(cb) === JSON.stringify(ca));
if (!run) problems.push('RUN record missing'); else {
  if (run[6] !== 'final') problems.push(`stage is ${run[6]}, expected final`);
  if (run[2] !== run[3]) problems.push('current_user differs from session_user');
  if (run[5] !== 'f') problems.push('server is in recovery (not the primary)');
}
if (d01?.status !== 'PASS') problems.push(`D01 identity gate is ${d01?.status}: the account cannot see every row, so the data checks are not valid`);
if (mism.length) problems.push(`${mism.length} check(s) differ from the expected result: ${mism.map((m) => m.check_id + ' (' + m.why + ')').join('; ')}`);
if (z99?.id !== 'Z99' || z99?.status !== 'PASS') problems.push('Z99 is not PASS');
if (!sameCounts) problems.push('row counts differ before/after (or are unreadable): the application may have been writing; rerun with it stopped');
const evidence_ok = problems.length === 0;
const dest = join(ROOT, 'evidence', 'g5_real_data', runId); mkdirSync(dest, { recursive: true });
for (const [p, n] of [[csv, 'script_b_live_output.csv'], [before, 'counts_before.csv'], [after, 'counts_after.csv']]) cpSync(p, join(dest, n));
const summary = { runId, validated_at: new Date().toISOString(), kind: 'G5 aggregate-only: Script B (stage final) run directly on the source by the data owner',
  operator_stated: { account: arg('account') ?? 'NOT STATED', operator: arg('operator') ?? 'NOT STATED' },
  source: run ? { database: run[1], run_as: run[2], server: run[4].slice(0, 60), stage: run[6] } : null,
  files_sha256: { output: sha(readFileSync(csv)), counts_before: sha(readFileSync(before)), counts_after: sha(readFileSync(after)), script_b: sha(readFileSync(join(HERE, '..', 'uuid_rehearsal', 'script_b_data.sql'))) },
  source_counts_before: cb, source_counts_after: ca, counts_identical: sameCounts, checks: rows.length, by_status: rows.reduce((a, r) => (a[r.status] = (a[r.status] ?? 0) + 1, a), {}),
  not_pass: rows.filter((r) => !['PASS', 'INFO', 'N/A'].includes(r.status)).map((r) => `${r.id}:${r.status}:${r.detail}`.slice(0, 200)), problems, evidence_ok,
  g5_complete: false, note: 'evidence_ok only means the technical checks passed; G5 is recorded complete only after the owner reviews and accepts this evidence in writing.' };
writeFileSync(join(dest, 'summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify({ runId, evidence_ok, problems, by_status: summary.by_status, evidence: dest }));
process.exitCode = evidence_ok ? 0 : 1;
