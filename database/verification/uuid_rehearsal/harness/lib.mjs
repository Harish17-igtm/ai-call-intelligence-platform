// lib.mjs - evidence-producing harness primitives for the disposable PostgreSQL 18 rehearsal.
// Everything that touches a database or a container goes through stage(): each call is ONE uniquely named stage with an
// expected exit code, captured stdout/stderr (+ sha256), and a hash-chained manifest row. Nothing here ever prints a secret.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const safe = (id) => id.replace(/[^A-Za-z0-9._-]/g, '_');
const ERROR_RX = /\b(ERROR|FATAL|PANIC)\b|errors ignored/i;

// ---- allow-lists: the ONLY databases/containers this harness may create, drop or touch ----------------------------------
const DB_ALLOW = /^(case_[0-9a-z_]+|ctrl[0-9a-z_]+|clone_[0-9a-z_]+|dump_src|dataonly_tpl|baseline_tpl|ai_call_uuid_migration_test)$/;
const DB_NEVER = /^(postgres|template0|template1|rehearsal_sentinel|ai_call_intelligence|ai_call_m1_scratch)$/;
export function assertDisposableDb(name) {
  if (DB_NEVER.test(name) || !DB_ALLOW.test(name)) throw new Error(`refusing: database name not in the disposable allow-list: ${name}`);
}

export class Harness {
  constructor({ runId, workDir, port, container, label, image }) {
    this.runId = runId; this.workDir = workDir; this.port = port; this.container = container; this.label = label; this.image = image;
    this.stageDir = join(workDir, 'stages'); mkdirSync(this.stageDir, { recursive: true });
    this.manifestPath = join(workDir, 'manifest.jsonl'); this.comparePath = join(workDir, 'compare.jsonl');
    this.planPath = join(workDir, 'plan.json');
    this.seen = new Set(); this.prevHash = 'GENESIS'; this.failures = [];
    this.env = { ...process.env, PGPASSFILE: join(workDir, 'pgpass.conf'), PGCLIENTENCODING: 'UTF8' };
    this.plan = [];
  }

  // declare a stage in the plan BEFORE it runs (the validator derives the required set from the plan)
  declare(id, expectedExit = 0, stderrPattern = null) {
    if (this.plan.some((p) => p.id === id)) throw new Error(`duplicate plan stage ${id}`);
    this.plan.push({ id, expectedExit, stderrPattern });
  }

  // run one stage. spec: {id, exe, args, env, expectedExit, stderrMustMatch:[regex strings], input, scriptFile, db, user}
  stage(spec) {
    const { id, exe, args, expectedExit = 0, stderrMustMatch = [], input, scriptFile, db = null, user = null, env = {}, cwd } = spec;
    if (this.seen.has(id)) throw new Error(`duplicate stage id ${id}`);
    this.seen.add(id);
    const planned = this.planIndex?.get(id);
    if (!planned) throw new Error(`stage ${id} was not declared in the plan before the run`);
    if (planned.expectedExit !== expectedExit) throw new Error(`stage ${id}: expected exit ${expectedExit} differs from the plan (${planned.expectedExit})`);
    const started = new Date().toISOString();
    const r = spawnSync(exe, args, { env: { ...this.env, ...env }, input, cwd, maxBuffer: 256 * 1024 * 1024 });
    const finished = new Date().toISOString();
    const out = r.stdout ?? Buffer.alloc(0); const err = r.stderr ?? Buffer.alloc(0);
    const exit = r.status === null ? 'NULL' : r.status;
    writeFileSync(join(this.stageDir, safe(id) + '.out'), out); writeFileSync(join(this.stageDir, safe(id) + '.err'), err);
    const errText = err.toString('utf8');
    const errorMatches = (errText.match(new RegExp(ERROR_RX.source, 'gi')) ?? []).length;
    let ok = exit === expectedExit;
    let why = ok ? '' : `exit ${exit} != expected ${expectedExit}`;
    if (ok && expectedExit === 0 && errorMatches > 0) { ok = false; why = `unexpected error text on stderr (${errorMatches})`; }
    if (ok && stderrMustMatch.length) {
      const miss = stderrMustMatch.filter((p) => !new RegExp(p, 'i').test(errText));
      if (miss.length) { ok = false; why = `expected stderr pattern(s) missing: ${miss.join(', ')}`; }
    }
    const row = {
      stage_id: id, exe, args_sha256: sha256(JSON.stringify(args)), script_sha256: scriptFile ? sha256(readFileSync(scriptFile)) : null,
      db, user, port: this.port, expected_exit: expectedExit, exit_code: exit, error_matches: errorMatches, stderr_must_match: stderrMustMatch,
      stdout_sha256: sha256(out), stderr_sha256: sha256(err), started, finished, ok, why,
    };
    this.record(row);
    if (!ok) this.failures.push(`${id}: ${why}`);
    return { id, exit, ok, why, out: out.toString('utf8'), err: errText };
  }

  record(row) {
    row.prev_row_sha256 = this.prevHash;
    row.row_sha256 = sha256(this.prevHash + '|' + JSON.stringify({ ...row, row_sha256: undefined }));
    this.prevHash = row.row_sha256;
    appendFileSync(this.manifestPath, JSON.stringify(row) + '\n');
  }

  psql({ id, user, db, file, sql, vars = {}, csv = true, expectedExit = 0, stderrMustMatch = [], single = false, tuplesOnly = false, verbose = false }) {
    const args = ['-X', '-w', '-h', '127.0.0.1', '-p', String(this.port), '-U', user, '-d', db, '-v', 'ON_ERROR_STOP=1'];
    if (verbose) args.push('-v', 'VERBOSITY=verbose');
    if (csv) args.push('--csv'); if (tuplesOnly) args.push('-At'); if (single) args.push('--single-transaction');
    for (const [k, v] of Object.entries(vars)) args.push('-v', `${k}=${v}`);
    if (file) args.push('-f', file); else args.push('-c', sql);
    return this.stage({ id, exe: 'psql', args, expectedExit, stderrMustMatch, scriptFile: file, db, user });
  }

  docker(id, args, opts = {}) { return this.stage({ id, exe: 'docker', args, ...opts }); }

  // strict target check: sentinel database present, data directory is the container's, container carries this run's label
  assertTarget() {
    const r = spawnSync('psql', ['-X', '-w', '-h', '127.0.0.1', '-p', String(this.port), '-U', 'postgres', '-d', 'rehearsal_sentinel', '-At', '-c',
      "select current_database()||'|'||current_setting('data_directory')||'|'||(select count(*) from pg_database where datname='rehearsal_sentinel')"], { env: this.env });
    const t = (r.stdout ?? '').toString().trim();
    if (r.status !== 0 || t !== 'rehearsal_sentinel|/var/lib/postgresql/18/docker|1') throw new Error('target check failed: not the rehearsal instance');
    const d = spawnSync('docker', ['inspect', this.container, '--format', '{{index .Config.Labels "aicall-verify"}}'], { env: this.env });
    if ((d.stdout ?? '').toString().trim() !== this.label) throw new Error('target check failed: container label mismatch');
    return true;
  }

  createCopy(id, template, name, owner = 'm1s_migrator') {
    assertDisposableDb(name); this.assertTarget();
    return this.psql({ id, user: 'postgres', db: 'postgres', csv: false, sql: `CREATE DATABASE ${name} TEMPLATE ${template} OWNER ${owner}` });
  }
  dropDb(id, name) {
    assertDisposableDb(name); this.assertTarget();
    return this.psql({ id, user: 'postgres', db: 'postgres', csv: false, sql: `DROP DATABASE ${name}` });
  }
  dbExists(name) {
    const r = spawnSync('psql', ['-X', '-w', '-h', '127.0.0.1', '-p', String(this.port), '-U', 'postgres', '-d', 'postgres', '-At', '-c', `select count(*) from pg_database where datname='${name}'`], { env: this.env });
    return (r.stdout ?? '').toString().trim() === '1';
  }
  scalar(user, db, sql) {
    const r = spawnSync('psql', ['-X', '-w', '-h', '127.0.0.1', '-p', String(this.port), '-U', user, '-d', db, '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { env: this.env });
    if (r.status !== 0) throw new Error('scalar query failed: ' + (r.stderr ?? '').toString().slice(0, 200));
    return (r.stdout ?? '').toString().trim();
  }

  // freeze the plan: nothing may run unless it was declared here first
  freezePlan() { this.planIndex = new Map(this.plan.map((p) => [p.id, p])); writeFileSync(this.planPath, JSON.stringify(this.plan, null, 1)); this.planSha256 = sha256(readFileSync(this.planPath)); }

  // an in-process stage (comparison, directory check, ...): recorded exactly like an external one
  internal(id, ok, payload, why = '') {
    if (this.seen.has(id)) throw new Error(`duplicate stage id ${id}`);
    this.seen.add(id);
    if (!this.planIndex?.get(id)) throw new Error(`stage ${id} was not declared in the plan before the run`);
    const out = Buffer.from(JSON.stringify(payload ?? {}, null, 1)); const err = Buffer.alloc(0);
    writeFileSync(join(this.stageDir, safe(id) + '.out'), out); writeFileSync(join(this.stageDir, safe(id) + '.err'), err);
    const t = new Date().toISOString();
    this.record({ stage_id: id, exe: 'internal', args_sha256: sha256(''), script_sha256: null, db: null, user: null, port: this.port, expected_exit: 0,
      exit_code: ok ? 0 : 1, error_matches: 0, stderr_must_match: [], stdout_sha256: sha256(out), stderr_sha256: sha256(err), started: t, finished: t, ok, why });
    if (!ok) this.failures.push(`${id}: ${why}`);
    return ok;
  }

  compare(stageId, runId, csvText, expected) {
    let rows;
    try { rows = extractChecks(csvText); } catch (e) { return this.internal(stageId, false, { error: e.message }, e.message); }
    const { ok, rows: cmp } = compareChecks(rows, expected);
    for (const r of cmp) appendFileSync(this.comparePath, JSON.stringify({ run_id: runId, ...r }) + '\n');
    return this.internal(stageId, ok, { checks: cmp.length, mismatches: cmp.filter((r) => !r.match) }, ok ? '' : `${cmp.filter((r) => !r.match).length} check mismatch(es)`);
  }
}

// ---- psql --csv result parsing: exactly one header line, Z99 last --------------------------------------------------------
export function parseCsvRows(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows;
}
export function extractChecks(csvText) {
  const rows = parseCsvRows(csvText);
  const hdr = rows.map((r, i) => (r.length === 6 && r.join(',') === 'id,area,descr,status,failing,detail' ? i : -1)).filter((i) => i >= 0);
  if (hdr.length !== 1) throw new Error(`result header found ${hdr.length} times (expected exactly 1)`);
  const out = [];
  for (const r of rows.slice(hdr[0] + 1)) {
    // psql prints bare command tags (e.g. ROLLBACK) after the result table: they are not result rows
    if (r.length === 1 && (r[0] === '' || /^(BEGIN|COMMIT|ROLLBACK|SET|DROP TABLE)$/.test(r[0]))) continue;
    if (r.length !== 6) throw new Error(`malformed result row: ${JSON.stringify(r).slice(0, 80)}`);
    out.push({ id: r[0], area: r[1], descr: r[2], status: r[3], failing: r[4] === '' ? null : Number(r[4]), detail: r[5] });
  }
  if (!out.length || out[out.length - 1].id !== 'Z99') throw new Error('Z99 is not the last row');
  return out;
}

// ---- expected-result model -----------------------------------------------------------------------------------------------
export const P0 = { status: 'PASS', failing: 0 };
export const F = (n, extra = {}) => ({ status: 'FAIL', failing: n, ...extra });
export const BL = { status: 'BLOCKED', failing: null };
export const INFO = { status: 'INFO', failing: null };
export const NA = { status: 'N/A', failing: null };

// merged = control + overrides (+ optional id_set_override). Z99 is derived (never trusted from an override).
export function mergeExpected(control, overrides = {}, idSet = null) {
  const m = new Map();
  for (const [id, spec] of Object.entries(control)) m.set(id, { ...spec });
  for (const [id, spec] of Object.entries(overrides)) m.set(id, { ...spec });
  if (idSet) for (const id of [...m.keys()]) if (!idSet.includes(id)) m.delete(id);
  m.delete('Z99');
  const bad = [...m.values()].filter((s) => s.status === 'FAIL' || s.status === 'BLOCKED').length;
  m.set('Z99', bad === 0 ? { status: 'PASS', failing: 0 } : { status: 'FAIL', failing: bad });
  return m;
}

// compare EVERY check id individually; returns {ok, rows[]}
export function compareChecks(actualRows, expected) {
  const actual = new Map(actualRows.map((r) => [r.id, r])); const rows = []; let ok = true;
  const ids = new Set([...expected.keys(), ...actual.keys()]);
  for (const id of [...ids].sort()) {
    const e = expected.get(id); const a = actual.get(id); let match = true; const why = [];
    if (!e) { match = false; why.push('unexpected check id'); }
    else if (!a) { match = false; why.push('missing check id'); }
    else {
      if (a.status !== e.status) { match = false; why.push(`status ${a.status} != ${e.status}`); }
      if (e.failing !== undefined && e.failing !== null && a.failing !== e.failing) { match = false; why.push(`failing ${a.failing} != ${e.failing}`); }
      if (e.failing_min !== undefined && !(a.failing !== null && a.failing >= e.failing_min)) { match = false; why.push(`failing ${a.failing} < min ${e.failing_min}`); }
      for (const s of e.detail_contains ?? []) if (!(a.detail ?? '').includes(s)) { match = false; why.push(`detail lacks "${s}"`); }
    }
    if (!match) ok = false;
    rows.push({ check_id: id, expected_status: e?.status ?? null, actual_status: a?.status ?? null, expected_failing: e?.failing ?? null,
      actual_failing: a?.failing ?? null, match, why: why.join('; ') });
  }
  return { ok, rows };
}

// ---- manifest validator (rejects missing/duplicate/extra stages, wrong exits, broken chain, tampered files, ...) ----------
export function validateManifest({ plan, manifestPath, comparePath, stageDir, expectedPort }) {
  const errors = []; const rows = readFileSync(manifestPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const byId = new Map(); const planIds = new Set(plan.map((p) => p.id));
  for (const r of rows) { if (byId.has(r.stage_id)) errors.push(`duplicate stage ${r.stage_id}`); byId.set(r.stage_id, r); }
  for (const p of plan) { if (!byId.has(p.id)) errors.push(`missing stage ${p.id}`); }
  for (const r of rows) if (!planIds.has(r.stage_id)) errors.push(`extra stage ${r.stage_id}`);
  let prev = 'GENESIS'; let lastStart = '';
  for (const r of rows) {
    if (r.prev_row_sha256 !== prev) errors.push(`hash chain broken at ${r.stage_id}`);
    // recompute exactly like record(): hash of (previous hash | the row without its own hash)
    const { row_sha256, ...rest } = r;
    if (sha256(prev + '|' + JSON.stringify(rest)) !== row_sha256) errors.push(`row hash mismatch at ${r.stage_id}`);
    prev = r.row_sha256;
    const p = plan.find((x) => x.id === r.stage_id);
    if (p) {
      if (p.expectedExit !== r.expected_exit) errors.push(`${r.stage_id}: expected_exit differs from plan`);
      if (r.exit_code === 'NULL' || r.exit_code === null) errors.push(`${r.stage_id}: null exit code`);
      else if (r.exit_code !== p.expectedExit) errors.push(`${r.stage_id}: exit ${r.exit_code} != expected ${p.expectedExit}`);
      if (p.expectedExit === 0 && r.error_matches > 0) errors.push(`${r.stage_id}: error text in a successful stage`);
      if (p.expectedExit !== 0 && !p.stderrPattern) errors.push(`${r.stage_id}: expected-failure stage without an expected-error pattern`);
      if (!r.ok) errors.push(`${r.stage_id}: stage not ok (${r.why})`);
    }
    if (r.started < lastStart) errors.push(`non-monotonic time at ${r.stage_id}`);
    lastStart = r.started;
    if (r.port !== expectedPort) errors.push(`${r.stage_id}: wrong port ${r.port}`);
    for (const ext of ['out', 'err']) {
      const f = join(stageDir, safe(r.stage_id) + '.' + ext);
      if (!existsSync(f)) errors.push(`${r.stage_id}: missing ${ext} file`);
      else if (sha256(readFileSync(f)) !== (ext === 'out' ? r.stdout_sha256 : r.stderr_sha256)) errors.push(`${r.stage_id}: ${ext} hash mismatch`);
    }
  }
  if (comparePath && existsSync(comparePath)) {
    for (const l of readFileSync(comparePath, 'utf8').split('\n').filter(Boolean)) { const c = JSON.parse(l); if (!c.match) errors.push(`compare mismatch ${c.run_id}/${c.check_id}: ${c.why}`); }
  }
  return { ok: errors.length === 0, errors, stages: rows.length };
}
