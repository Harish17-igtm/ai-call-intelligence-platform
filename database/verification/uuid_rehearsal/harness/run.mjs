#!/usr/bin/env node
// run.mjs - disposable PostgreSQL 18 rehearsal: instance, baseline (001-017), controls, negative-test matrix, evidence, cleanup.
// It never connects to the shared scratch/production databases: every connection goes to 127.0.0.1:<PORT> (a container created by this run,
// verified by label + sentinel database before any destructive step). It prints no secret.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { functionBodyHashes } from '../function_body_hashes.mjs';
import { CONTROL_A, CONTROL_A_CLONE, CONTROL_B_DATAONLY, CONTROL_B_FINAL, ZERO64, cases } from './cases.mjs';
import { Harness, assertDisposableDb, mergeExpected, sha256, validateManifest } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..', '..');
const DBDIR = join(ROOT, 'database');
const REH = join(DBDIR, 'verification', 'uuid_rehearsal');
const PORT = 56432;
const IMAGE = 'postgres:18';
const runId = process.argv[2] ?? 'r' + new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const WORK = `C:/ai-call-verify/${runId}`;
const WORK_WIN = WORK.replace(/\//g, '\\');
const CNAME = `aicall-rehearsal-${runId}`;
const BASE_DB = 'ai_call_uuid_migration_test';
const SCRIPT_A = join(REH, 'script_a_catalog.sql'); const SCRIPT_B = join(REH, 'script_b_data.sql'); const GOLDEN_SQL = join(REH, 'golden_generator.sql');
const EXCLUDED = ['audit_logs', 'notifications', 'usage_logs', 'recording_metadata', 'organization_subscriptions'];
const TABLE_DATA_EXPECTED = ['organizations', 'users', 'departments', 'employees', 'call_categories', 'product_services', 'call_recordings', 'roles', 'permissions', 'role_permissions', 'subscription_plans'];
const CHECK_NAMES_21 = ['bucket_not_empty', 'consent_version_not_empty', 'customer_ref_not_blank', 'duration_positive', 'file_extension', 'file_size_positive', 'filename_not_empty', 'mime_type_audio', 'outcome_not_blank', 'recording_status', 'sha256_format', 'soft_delete', 'storage_key_is_key', 'storage_provider', 'upload_failure_reason', 'upload_lifecycle', 'upload_status'].map((n) => 'chk_call_recordings_' + n)
  .concat(['code_not_empty', 'designation_not_blank', 'name_not_empty', 'status'].map((n) => 'chk_employees_' + n)).sort();
const idSafe = (id) => id.toLowerCase().replace(/[^0-9a-z]/g, '_');
const caseDb = (id) => `case_${idSafe(id)}`;

mkdirSync(WORK, { recursive: true }); mkdirSync(join(WORK, 'inject'), { recursive: true });
const h = new Harness({ runId, workDir: WORK, port: PORT, container: CNAME, label: runId, image: IMAGE });
const results = []; // per-case verdicts for the report

// ------------------------------------------------------------------------------------------------------------------------
// plan (declared in full BEFORE anything runs)
// ------------------------------------------------------------------------------------------------------------------------
const D = (id, e = 0, pat = null) => h.declare(id, e, pat);
const injectItems = (c) => (c.inject ?? []).map((x) => (typeof x === 'string' ? { sql: x } : x));
function planCase(c) {
  const id = c.id;
  if (c.kind === 'clone') {
    ['createdb', 'restore_predata', 'restore_data', 'B_dataonly', 'B_dataonly.compare', 'restore_postdata', 'counts', 'seqvals', 'A', 'A.compare', 'B', 'B.compare', 'seq_observation', 'discard', 'discard_verify']
      .forEach((s) => D(`${id}.${s}`));
    return;
  }
  if (c.kind === 'restore-fail') {
    ['createdb', 'restore_predata', 'restore_data'].forEach((s) => D(`${id}.${s}`));
    if (c.mode === 'conflict') { D(`${id}.inject.1`); D(`${id}.restore_postdata`, 1, 'already exists|errors ignored'); }
    else { D(`${id}.restore_postdata_1`); D(`${id}.restore_postdata_2`, 1, 'already exists|errors ignored'); }
    D(`${id}.validator_rejects`); D(`${id}.discard`); D(`${id}.discard_verify`);
    return;
  }
  D(`${id}.copy`);
  if (c.B !== null) D(`${id}.pre.counts`);
  if (c.A !== null) { D(`${id}.pre.A`); D(`${id}.pre.A.compare`); }
  if (c.B !== null) { D(`${id}.pre.B`); D(`${id}.pre.B.compare`); }
  injectItems(c).forEach((it, i) => D(`${id}.inject.${i + 1}`, it.expectedExit ?? 0, it.stderr ? it.stderr.join(' && ') : null));
  if (c.B !== null && injectItems(c).length) D(`${id}.counts`);
  if (c.A !== null) { D(`${id}.A`); D(`${id}.A.compare`); }
  if (c.B !== null) { D(`${id}.B`); D(`${id}.B.compare`); }
  D(`${id}.discard`); D(`${id}.discard_verify`);
}
function buildPlan() {
  ['psql_version', 'pg_dump_version', 'pg_restore_version', 'docker_version', 'image_digest', 'hashes', 'volumes_before', 'docker_run', 'sentinel', 'target_check'].forEach((s) => D(`ENV.${s}`));
  D('BASE.roles'); D('BASE.createdb');
  for (let i = 1; i <= 14; i++) D(`BASE.mig${String(i).padStart(3, '0')}`);
  ['seed', 'mig015', 'mig016', 'mig017', 'verify_state', 'rename', 'lock'].forEach((s) => D(`BASE.${s}`));
  ['copy', 'generate', 'review', 'discard', 'discard_verify'].forEach((s) => D(`GOLD.${s}`));
  ['copy', 'counts', 'sequences', 'seqvals', 'dump', 'hash', 'toc', 'toc_pre', 'toc_data', 'toc_post', 'toc_check'].forEach((s) => D(`DUMP.${s}`));
  ['createdb', 'restore_predata', 'restore_data', 'lock'].forEach((s) => D(`DATAONLY.${s}`));
  for (const c of cases) planCase(c);
  planCase({ id: '0z', kind: undefined, A: {}, B: {}, inject: [] });
  ['discard', 'discard_verify'].forEach((s) => D(`DUMP.dump_src.${s}`));
  D('FINAL.baseline_state'); ['35', '36', '37', '38', '39'].forEach((n) => D(`TAMPER.${n}`));
  D('END.docker_rm'); D('END.volumes_after'); D('END.container_gone');
  h.freezePlan();
}

// ------------------------------------------------------------------------------------------------------------------------
// helpers
// ------------------------------------------------------------------------------------------------------------------------
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const portOpen = () => new Promise((res) => { const s = net.connect(PORT, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
const run = (exe, args) => spawnSync(exe, args, { env: h.env });
const dumpFile = `${WORK}/clone.dump`;
const pgArgs = (user, db) => ['-w', '-h', '127.0.0.1', '-p', String(PORT), '-U', user, '-d', db];
let GOLDEN = ''; let HASHES = {}; let BASELINE_COUNTS = '';
const hashesBase = functionBodyHashes();

function aVars(c, scope = 'live') {
  const a = c.A ?? {}; const v = { scope };
  if (!a.omitMd5) Object.assign(v, hashesBase);
  const g = a.golden ? a.golden(GOLDEN.split(';')) : GOLDEN;
  if (!(a.omit ?? []).includes('golden_chk')) v.golden_chk = g;
  return v;
}
function countsVars(counts) { const [o, u, d, e, r] = counts.split(',').map(Number); return { o, u, d, e, r }; }
function bVars(c, counts, stage) {
  const b = c.B ?? {}; const n = countsVars(counts);
  const v = { stage: b.stage ?? stage ?? 'final', clone_source: `rehearsal_${idSafe(c.id)}`, dump_sha256: ZERO64,
    src_organizations: n.o, src_users: n.u, src_departments: n.d, src_employees: n.e, src_recordings: n.r };
  Object.assign(v, b.vars ?? {});
  for (const k of b.omit ?? []) delete v[k];
  return v;
}
const COUNTS_SQL = `select (select count(*) from public.organizations)||','||(select count(*) from public.users)||','||(select count(*) from public.departments)||','||(select count(*) from public.employees)||','||(select count(*) from public.call_recordings)`;
function srcFor(c, pre, post) {
  const m = c.srcCounts ?? 'post';
  if (m === 'baseline') return pre;
  if (m === 'employees+1') { const p = pre.split(','); p[3] = String(Number(p[3]) + 1); return p.join(','); }
  return post ?? pre;
}
const expA = (c, scope) => mergeExpected(scope === 'clone' ? CONTROL_A_CLONE : CONTROL_A, c.A?.overrides ?? {}, c.A?.idSet ?? null);
function expB(c) {
  const dataonly = (c.B?.control === 'dataonly');
  return mergeExpected(dataonly ? CONTROL_B_DATAONLY : CONTROL_B_FINAL, c.B?.overrides ?? {}, c.B?.idSet ?? null);
}
function discard(id, db) {
  h.dropDb(`${id}.discard`, db);
  const gone = !h.dbExists(db);
  h.internal(`${id}.discard_verify`, gone, { database: db, exists_after_drop: !gone }, gone ? '' : 'database still exists');
}
const restore = (id, db, section, { exitOnError = true, expectedExit = 0, pat = [] } = {}) =>
  h.stage({ id, exe: 'pg_restore', args: [...pgArgs('postgres', db), '--no-owner', '--no-acl', ...(exitOnError ? ['--exit-on-error'] : []), `--section=${section}`, dumpFile], expectedExit, stderrMustMatch: pat, db, user: 'postgres' });
const mkdbPlain = (id, db) => { assertDisposableDb(db); h.assertTarget(); return h.psql({ id, user: 'postgres', db: 'postgres', csv: false, sql: `CREATE DATABASE ${db} OWNER m1s_migrator` }); };

function writeInject(c, i, text) { const f = `${WORK}/inject/${idSafe(c.id)}.${i}.sql`; writeFileSync(f, text.endsWith('\n') ? text : text + '\n'); return f; }

// ------------------------------------------------------------------------------------------------------------------------
// standard case: independent copy, pre-injection control, injection, observed A/B, per-check comparison, discard
// ------------------------------------------------------------------------------------------------------------------------
function runStandard(c) {
  const id = c.id; const db = caseDb(id); const hasInject = injectItems(c).length > 0;
  h.createCopy(`${id}.copy`, c.template === 'dataonly_tpl' ? 'dataonly_tpl' : 'baseline_tpl', db);
  let pre = null;
  if (c.B !== null) pre = h.psql({ id: `${id}.pre.counts`, user: 'postgres', db, csv: false, tuplesOnly: true, sql: COUNTS_SQL }).out.trim();
  const preCounts = pre;
  const dataonly = c.template === 'dataonly_tpl';
  if (c.A !== null) {
    const r = h.psql({ id: `${id}.pre.A`, user: 'm1s_auditor', db, file: SCRIPT_A, vars: aVars({ A: {} }) });
    h.compare(`${id}.pre.A.compare`, `${id}.pre.A`, r.out, mergeExpected(CONTROL_A));
  }
  if (c.B !== null) {
    const r = h.psql({ id: `${id}.pre.B`, user: 'postgres', db, file: SCRIPT_B, vars: bVars({ id, B: {} }, preCounts, dataonly ? 'data-only' : 'final') });
    h.compare(`${id}.pre.B.compare`, `${id}.pre.B`, r.out, mergeExpected(dataonly ? CONTROL_B_DATAONLY : CONTROL_B_FINAL));
  }
  injectItems(c).forEach((it, i) => {
    const f = writeInject(c, i + 1, it.sql);
    h.psql({ id: `${id}.inject.${i + 1}`, user: 'postgres', db, file: f, csv: false, expectedExit: it.expectedExit ?? 0, stderrMustMatch: it.stderr ?? [], verbose: !!it.verbose });
  });
  let post = null;
  if (c.B !== null && hasInject) post = h.psql({ id: `${id}.counts`, user: 'postgres', db, csv: false, tuplesOnly: true, sql: COUNTS_SQL }).out.trim();
  if (c.A !== null) {
    const r = h.psql({ id: `${id}.A`, user: c.A.user ?? 'm1s_auditor', db, file: SCRIPT_A, vars: aVars(c) });
    h.compare(`${id}.A.compare`, `${id}.A`, r.out, expA(c, 'live'));
  }
  if (c.B !== null) {
    const stage = dataonly ? 'data-only' : 'final';
    const r = h.psql({ id: `${id}.B`, user: c.B.user ?? 'postgres', db, file: SCRIPT_B, vars: bVars(c, srcFor(c, preCounts, post), stage) });
    h.compare(`${id}.B.compare`, `${id}.B`, r.out, expB(c));
  }
  discard(id, db);
}

// 0c: clone restored in three sections from the dump (A scope=clone, B data-only then final)
function runClone(c) {
  const id = c.id; const db = `clone_${idSafe(id)}`;
  mkdbPlain(`${id}.createdb`, db);
  restore(`${id}.restore_predata`, db, 'pre-data'); restore(`${id}.restore_data`, db, 'data');
  const bd = h.psql({ id: `${id}.B_dataonly`, user: 'postgres', db, file: SCRIPT_B, vars: { stage: 'data-only', clone_source: BASE_DB, dump_sha256: HASHES.dump_sha256, ...Object.fromEntries(Object.entries(countsVars(BASELINE_COUNTS)).map(([k, v]) => [{ o: 'src_organizations', u: 'src_users', d: 'src_departments', e: 'src_employees', r: 'src_recordings' }[k], v])) } });
  h.compare(`${id}.B_dataonly.compare`, `${id}.B_dataonly`, bd.out, mergeExpected(CONTROL_B_DATAONLY));
  restore(`${id}.restore_postdata`, db, 'post-data', { exitOnError: false });
  h.psql({ id: `${id}.counts`, user: 'postgres', db, csv: false, tuplesOnly: true, sql: COUNTS_SQL });
  const sv = h.psql({ id: `${id}.seqvals`, user: 'postgres', db, csv: false, tuplesOnly: true, sql: `select sequencename||'='||coalesce(last_value::text,'null') from pg_sequences where schemaname='public' order by 1` });
  const a = h.psql({ id: `${id}.A`, user: 'postgres', db, file: SCRIPT_A, vars: aVars({ A: {} }, 'clone') });
  h.compare(`${id}.A.compare`, `${id}.A`, a.out, mergeExpected(CONTROL_A_CLONE));
  const n = countsVars(BASELINE_COUNTS);
  const b = h.psql({ id: `${id}.B`, user: 'postgres', db, file: SCRIPT_B, vars: { stage: 'final', clone_source: BASE_DB, dump_sha256: HASHES.dump_sha256, src_organizations: n.o, src_users: n.u, src_departments: n.d, src_employees: n.e, src_recordings: n.r } });
  h.compare(`${id}.B.compare`, `${id}.B`, b.out, mergeExpected(CONTROL_B_FINAL));
  const srcSeq = HASHES.seqvals_source; const same = srcSeq === sv.out.trim();
  h.internal(`${id}.seq_observation`, true, { note: 'observation, not an assertion', clone_equals_source: same, source: srcSeq.split('\n'), clone: sv.out.trim().split('\n') });
  discard(id, db);
}

// 34a/34b: a post-data restore failure must be visible: the stage is an EXPECTED failure here, and the real validator must REJECT it
function runRestoreFail(c) {
  const id = c.id; const db = `clone_${idSafe(id)}`;
  mkdbPlain(`${id}.createdb`, db);
  restore(`${id}.restore_predata`, db, 'pre-data'); restore(`${id}.restore_data`, db, 'data');
  let failId;
  if (c.mode === 'conflict') {
    const f = writeInject(c, 1, 'CREATE INDEX idx_employees_org_department ON public.employees (full_name);');
    h.psql({ id: `${id}.inject.1`, user: 'postgres', db, file: f, csv: false });
    failId = `${id}.restore_postdata`;
    restore(failId, db, 'post-data', { exitOnError: false, expectedExit: 1, pat: ['already exists|errors ignored'] });
  } else {
    restore(`${id}.restore_postdata_1`, db, 'post-data', { exitOnError: false });
    failId = `${id}.restore_postdata_2`;
    restore(failId, db, 'post-data', { exitOnError: false, expectedExit: 1, pat: ['already exists|errors ignored'] });
  }
  // the SAME row, judged by the real validator under the plan a real clone would have (expected exit 0), must be rejected
  const row = JSON.parse(readFileSync(h.manifestPath, 'utf8').split('\n').filter(Boolean).map((l) => l).find((l) => JSON.parse(l).stage_id === failId));
  const realPlan = [{ id: failId, expectedExit: 0, stderrPattern: null }];
  const probeDir = join(WORK, 'validator_probe'); mkdirSync(probeDir, { recursive: true });
  const man = join(probeDir, `${idSafe(id)}.jsonl`);
  writeFileSync(man, JSON.stringify({ ...row, expected_exit: 0, prev_row_sha256: 'GENESIS', row_sha256: undefined }) + '\n');
  // re-seal the probe row so only the exit-code rule can reject it
  const { row_sha256, ...rest } = JSON.parse(readFileSync(man, 'utf8')); const sealed = { ...rest, row_sha256: sha256('GENESIS|' + JSON.stringify(rest)) };
  writeFileSync(man, JSON.stringify(sealed) + '\n');
  const verdict = validateManifest({ plan: realPlan, manifestPath: man, comparePath: null, stageDir: h.stageDir, expectedPort: PORT });
  const rejected = !verdict.ok && verdict.errors.some((e) => /exit 1 != expected 0/.test(e) || /error text in a successful stage/.test(e));
  h.internal(`${id}.validator_rejects`, rejected, { validator_ok: verdict.ok, errors: verdict.errors }, rejected ? '' : 'validator did NOT reject a failed post-data restore');
  discard(id, db);
}

// ------------------------------------------------------------------------------------------------------------------------
// main
// ------------------------------------------------------------------------------------------------------------------------
async function main() {
  if (await portOpen()) throw new Error(`port ${PORT} is already in use; refusing to start`);
  buildPlan();

  // secrets (files only; values never printed)
  const names = ['postgres', 'm1s_migrator', 'm1s_app', 'm1s_auditor', 'm1s_tester', 'verifier_nb', 'verifier_inh'];
  const pw = Object.fromEntries(names.map((n) => [n, randomBytes(18).toString('base64url')]));
  writeFileSync(`${WORK}/pw.txt`, pw.postgres);
  writeFileSync(`${WORK}/pgpass.conf`, names.map((n) => `127.0.0.1:${PORT}:*:${n}:${pw[n]}`).join('\n') + '\n');

  // ENV evidence
  h.stage({ id: 'ENV.psql_version', exe: 'psql', args: ['--version'] });
  h.stage({ id: 'ENV.pg_dump_version', exe: 'pg_dump', args: ['--version'] });
  h.stage({ id: 'ENV.pg_restore_version', exe: 'pg_restore', args: ['--version'] });
  h.stage({ id: 'ENV.docker_version', exe: 'docker', args: ['version', '--format', '{{.Server.Version}}'] });
  const dig = h.stage({ id: 'ENV.image_digest', exe: 'docker', args: ['image', 'inspect', IMAGE, '--format', '{{index .RepoDigests 0}} {{.Id}}'] });
  const hashFiles = {};
  const addHash = (p) => { hashFiles[p.replace(ROOT, '').replace(/\\/g, '/')] = sha256(readFileSync(p)); };
  [SCRIPT_A, SCRIPT_B, GOLDEN_SQL, join(REH, 'function_body_hashes.mjs'), join(HERE, 'lib.mjs'), join(HERE, 'cases.mjs'), join(HERE, 'run.mjs'),
    join(DBDIR, 'uuid_migration', 'sync_post_cutover.sql'), join(DBDIR, 'uuid_migration', 'sync_pre_cutover.sql'), join(DBDIR, 'uuid_migration', 'test_seed_synthetic.sql'),
    join(DBDIR, 'uuid_migration', 'verify_state.sql'), join(DBDIR, 'uuid_migration', 'rollback_017.sql'), join(DBDIR, 'uuid_migration', 'rollback_015_016.sql'),
    ...readdirSync(join(DBDIR, 'migrations')).filter((f) => f.endsWith('.sql')).map((f) => join(DBDIR, 'migrations', f))].forEach(addHash);
  h.internal('ENV.hashes', true, { plan_sha256: h.planSha256, image: dig.out.trim(), function_body_md5: hashesBase, files: hashFiles });
  const volsBefore = run('docker', ['volume', 'ls', '-q']).stdout.toString().split(/\r?\n/).filter(Boolean).sort();
  h.internal('ENV.volumes_before', true, { count: volsBefore.length, volumes: volsBefore });
  h.docker('ENV.docker_run', ['run', '-d', '--name', CNAME, '--label', `aicall-verify=${runId}`, '-e', 'POSTGRES_PASSWORD_FILE=/run/secrets/pg_pw',
    '--mount', `type=bind,source=${WORK_WIN}\\pw.txt,target=/run/secrets/pg_pw,readonly`, '--tmpfs', '/var/lib/postgresql:rw,size=1g', '-p', `127.0.0.1:${PORT}:5432`, IMAGE]);
  let ready = false;
  for (let i = 0; i < 40 && !ready; i++) { sleepMs(1500); ready = run('pg_isready', ['-h', '127.0.0.1', '-p', String(PORT), '-U', 'postgres']).status === 0; }
  if (!ready) throw new Error('disposable instance did not become ready');
  sleepMs(2000);
  h.psql({ id: 'ENV.sentinel', user: 'postgres', db: 'postgres', csv: false, sql: 'CREATE DATABASE rehearsal_sentinel' });
  h.internal('ENV.target_check', h.assertTarget(), { sentinel: true, container_label: runId, data_directory: '/var/lib/postgresql/18/docker' });

  // roles (reviewed attributes of M1R_provision_scratch_roles.sql + the two group roles 012 needs; see report: documented adaptation)
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  const rolesSql = `CREATE ROLE ai_call_app NOLOGIN;
CREATE ROLE ai_call_platform NOLOGIN;
CREATE ROLE m1s_lookup_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS;
CREATE ROLE bypass_parent NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS;
CREATE ROLE m1s_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${q(pw.m1s_migrator)};
CREATE ROLE m1s_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${q(pw.m1s_app)} IN ROLE ai_call_app;
CREATE ROLE m1s_auditor LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${q(pw.m1s_auditor)};
CREATE ROLE m1s_tester LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${q(pw.m1s_tester)};
CREATE ROLE verifier_nb LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${q(pw.verifier_nb)};
CREATE ROLE verifier_inh LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${q(pw.verifier_inh)} IN ROLE bypass_parent;
`;
  const rf = `${WORK}/_roles.sql`; writeFileSync(rf, rolesSql);
  h.psql({ id: 'BASE.roles', user: 'postgres', db: 'postgres', file: rf, csv: false }); rmSync(rf, { force: true });
  // CREATE DATABASE cannot run in a multi-statement -c string (implicit transaction), so a file is used: each statement autocommits
  const cf = `${WORK}/_createdb.sql`;
  writeFileSync(cf, `CREATE DATABASE ${BASE_DB} WITH OWNER = m1s_migrator TEMPLATE = template0 ENCODING = 'UTF8';
REVOKE ALL ON DATABASE ${BASE_DB} FROM PUBLIC;
GRANT CONNECT ON DATABASE ${BASE_DB} TO m1s_app, m1s_auditor, m1s_tester, verifier_nb, verifier_inh;
`);
  h.psql({ id: 'BASE.createdb', user: 'postgres', db: 'postgres', file: cf, csv: false });

  // baseline: 001-014 and the seed as the owner; 015 as the owner; 016 and 017 as the INSTANCE superuser (016 cannot pass as a non-bypass owner:
  // its last two checks read FORCE-RLS tables users/departments; documented defect). Built exactly once.
  const migs = readdirSync(join(DBDIR, 'migrations')).filter((f) => /^0(0[1-9]|1[0-4])_/.test(f)).sort();
  migs.forEach((f, i) => h.psql({ id: `BASE.mig${String(i + 1).padStart(3, '0')}`, user: 'm1s_migrator', db: BASE_DB, file: join(DBDIR, 'migrations', f), csv: false, single: true }));
  h.psql({ id: 'BASE.seed', user: 'm1s_migrator', db: BASE_DB, file: join(DBDIR, 'uuid_migration', 'test_seed_synthetic.sql'), csv: false });
  const ev = { expected_database: BASE_DB };
  h.psql({ id: 'BASE.mig015', user: 'm1s_migrator', db: BASE_DB, file: join(DBDIR, 'migrations', '015_employee_uuid_expand.sql'), csv: false, single: true, vars: ev });
  h.psql({ id: 'BASE.mig016', user: 'postgres', db: BASE_DB, file: join(DBDIR, 'migrations', '016_employee_uuid_backfill_validate.sql'), csv: false, single: true, vars: ev });
  h.psql({ id: 'BASE.mig017', user: 'postgres', db: BASE_DB, file: join(DBDIR, 'migrations', '017_employee_uuid_cutover.sql'), csv: false, single: true, vars: ev });
  h.psql({ id: 'BASE.verify_state', user: 'postgres', db: BASE_DB, file: join(DBDIR, 'uuid_migration', 'verify_state.sql'), csv: false, vars: ev });
  h.psql({ id: 'BASE.rename', user: 'postgres', db: 'postgres', csv: false, sql: `ALTER DATABASE ${BASE_DB} RENAME TO baseline_tpl` });
  h.psql({ id: 'BASE.lock', user: 'postgres', db: 'postgres', csv: false, sql: `ALTER DATABASE baseline_tpl WITH ALLOW_CONNECTIONS false IS_TEMPLATE true` });

  // golden CHECK hashes from a clean copy; reviewed against the 21 expected names
  h.createCopy('GOLD.copy', 'baseline_tpl', 'ctrl_gold');
  GOLDEN = h.psql({ id: 'GOLD.generate', user: 'postgres', db: 'ctrl_gold', file: GOLDEN_SQL, csv: false, tuplesOnly: true }).out.split('\n').find((l) => l.includes('=')).trim();
  const gnames = GOLDEN.split(';').map((e) => e.split('=')[0]).sort();
  const gok = JSON.stringify(gnames) === JSON.stringify(CHECK_NAMES_21);
  h.internal('GOLD.review', gok, { entries: gnames.length, names_equal_expected_21: gok, golden_sha256: sha256(GOLDEN) }, gok ? '' : 'golden names differ from the expected 21');
  discard('GOLD', 'ctrl_gold');

  // dump of a clean copy (instance superuser; --enable-row-security is NEVER used), TOC and sequence observations
  h.createCopy('DUMP.copy', 'baseline_tpl', 'dump_src');
  BASELINE_COUNTS = h.psql({ id: 'DUMP.counts', user: 'postgres', db: 'dump_src', csv: false, tuplesOnly: true, sql: COUNTS_SQL }).out.trim();
  const seqNames = h.psql({ id: 'DUMP.sequences', user: 'postgres', db: 'dump_src', csv: false, tuplesOnly: true, sql: `select relname from pg_class where relkind='S' and relnamespace='public'::regnamespace order by 1` }).out.trim().split('\n').filter(Boolean);
  const seqSrc = h.psql({ id: 'DUMP.seqvals', user: 'postgres', db: 'dump_src', csv: false, tuplesOnly: true, sql: `select sequencename||'='||coalesce(last_value::text,'null') from pg_sequences where schemaname='public' order by 1` }).out.trim();
  h.stage({ id: 'DUMP.dump', exe: 'pg_dump', args: [...pgArgs('postgres', 'dump_src'), '-Fc', '--no-owner', '--no-acl', '--lock-wait-timeout=10s', ...EXCLUDED.map((t) => `--exclude-table-data=public.${t}`), '-f', dumpFile], db: 'dump_src', user: 'postgres' });
  const dh = h.stage({ id: 'DUMP.hash', exe: process.execPath, args: ['-e', `console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync(${JSON.stringify(dumpFile)})).digest('hex'))`] });
  const dumpSha = dh.out.trim();
  const toc = (id, extra) => h.stage({ id, exe: 'pg_restore', args: ['--list', ...extra, dumpFile] });
  const tocAll = toc('DUMP.toc', []); const tocPre = toc('DUMP.toc_pre', ['--section=pre-data']); const tocData = toc('DUMP.toc_data', ['--section=data']); const tocPost = toc('DUMP.toc_post', ['--section=post-data']);
  const dataTables = [...tocAll.out.matchAll(/TABLE DATA public (\w+)/g)].map((m) => m[1]).sort();
  const seqSets = [...tocAll.out.matchAll(/SEQUENCE SET public (\w+)/g)].map((m) => m[1]).sort();
  const sect = (txt, rx) => (txt.match(rx) ?? []).length;
  const tocOk = JSON.stringify(dataTables) === JSON.stringify([...TABLE_DATA_EXPECTED].sort()) && EXCLUDED.every((t) => !dataTables.includes(t))
    && sect(tocPost.out, / INDEX public /g) > 0 && /INDEX public idx_employees_org_department/.test(tocPost.out);
  h.internal('DUMP.toc_check', tocOk, {
    table_data_entries: dataTables, table_data_expected: TABLE_DATA_EXPECTED, excluded_absent: EXCLUDED.every((t) => !dataTables.includes(t)),
    identity_and_other_sequences_in_source: seqNames, sequence_set_entries: seqSets,
    observed_sections: { 'ROW SECURITY': { pre: sect(tocPre.out, /ROW SECURITY /g), post: sect(tocPost.out, /ROW SECURITY /g) }, POLICY: { pre: sect(tocPre.out, / POLICY /g), post: sect(tocPost.out, / POLICY /g) },
      TRIGGER: { pre: sect(tocPre.out, / TRIGGER /g), post: sect(tocPost.out, / TRIGGER /g) }, INDEX: { pre: sect(tocPre.out, / INDEX /g), post: sect(tocPost.out, / INDEX /g) },
      FK_CONSTRAINT: { pre: sect(tocPre.out, /FK CONSTRAINT /g), post: sect(tocPost.out, /FK CONSTRAINT /g) } },
  }, tocOk ? '' : 'archive entries differ from the expected set');
  HASHES = { dump_sha256: dumpSha, seqvals_source: seqSrc };

  // data-only template: pre-data + data restored, post-data NOT applied
  h.psql({ id: 'DATAONLY.createdb', user: 'postgres', db: 'postgres', csv: false, sql: `CREATE DATABASE dataonly_tpl OWNER m1s_migrator` });
  restore('DATAONLY.restore_predata', 'dataonly_tpl', 'pre-data'); restore('DATAONLY.restore_data', 'dataonly_tpl', 'data');
  h.psql({ id: 'DATAONLY.lock', user: 'postgres', db: 'postgres', csv: false, sql: `ALTER DATABASE dataonly_tpl WITH ALLOW_CONNECTIONS false IS_TEMPLATE true` });

  // the matrix (0, 0b, 0c first; 0z last)
  for (const c of [...cases, { id: '0z', desc: 'final control on a fresh copy of the baseline', A: { overrides: {} }, B: { overrides: {} }, template: 'baseline_tpl' }]) {
    const t0 = h.failures.length;
    try {
      if (c.kind === 'clone') runClone(c); else if (c.kind === 'restore-fail') runRestoreFail(c); else runStandard(c);
    } catch (e) { h.failures.push(`${c.id}: HARNESS ERROR ${e.message}`); }
    results.push({ id: c.id, desc: c.desc ?? '', pass: h.failures.length === t0, failures: h.failures.slice(t0) });
    process.stdout.write(`${c.id}:${h.failures.length === t0 ? 'PASS' : 'FAIL'} `);
  }
  process.stdout.write('\n');
  discard('DUMP.dump_src', 'dump_src');

  // baseline integrity (never connected to it): flags, no sessions
  const bs = h.scalar('postgres', 'postgres', `select datallowconn||','||datistemplate||','||(select count(*) from pg_stat_activity where datname='baseline_tpl') from pg_database where datname='baseline_tpl'`);
  h.internal('FINAL.baseline_state', bs === 'false,true,0', { baseline_tpl: bs, expected: 'false,true,0 (connections blocked, template, no sessions)' }, bs === 'false,true,0' ? '' : 'baseline state changed');

  // manifest tamper tests (35-39): each tampered copy of THIS run's evidence must be rejected by the real validator
  const rowsNow = readFileSync(h.manifestPath, 'utf8').split('\n').filter(Boolean);
  const planNow = JSON.parse(readFileSync(h.planPath, 'utf8'));
  const tamper = (id, mutate, expectRx) => {
    const lines = mutate([...rowsNow]); const p = join(WORK, 'validator_probe', `t${id}.jsonl`); writeFileSync(p, lines.join('\n') + '\n');
    const plan = planNow.filter((x) => rowsNow.some((l) => JSON.parse(l).stage_id === x.id) || id !== '35' || true).filter((x) => rowsNow.some((l) => JSON.parse(l).stage_id === x.id));
    const v = validateManifest({ plan, manifestPath: p, comparePath: null, stageDir: h.stageDir, expectedPort: PORT });
    const ok = !v.ok && v.errors.some((e) => expectRx.test(e));
    h.internal(`TAMPER.${id}`, ok, { validator_ok: v.ok, first_errors: v.errors.slice(0, 3) }, ok ? '' : `validator did not reject tampered manifest (${id})`);
  };
  tamper('35', (l) => l.filter((_, i) => i !== 3), /missing stage|hash chain broken/);
  tamper('36', (l) => [...l, l[2]], /duplicate stage/);
  tamper('37', (l) => { const r = JSON.parse(l[5]); r.exit_code = null; l[5] = JSON.stringify(r); return l; }, /null exit code|hash/);
  tamper('38', (l) => { const r = JSON.parse(l[7]); r.stdout_sha256 = '0'.repeat(64); l[7] = JSON.stringify(r); return l; }, /hash chain|row hash mismatch|hash mismatch/);
  tamper('39', (l) => { const r = JSON.parse(l[9]); r.port = 5432; l[9] = JSON.stringify(r); return l; }, /wrong port|row hash mismatch/);

  // cleanup: exactly this run's container, by name + label; then volume comparison
  const lab = run('docker', ['inspect', CNAME, '--format', '{{index .Config.Labels "aicall-verify"}}']).stdout.toString().trim();
  if (lab !== runId) throw new Error('refusing to remove a container that does not carry this run label');
  h.docker('END.docker_rm', ['rm', '-f', '-v', CNAME]);
  const volsAfter = run('docker', ['volume', 'ls', '-q']).stdout.toString().split(/\r?\n/).filter(Boolean).sort();
  const same = JSON.stringify(volsAfter) === JSON.stringify(volsBefore);
  h.internal('END.volumes_after', same, { before: volsBefore.length, after: volsAfter.length }, same ? '' : 'docker volume list changed');
  const gone = run('docker', ['inspect', CNAME]).status !== 0 && !(await portOpen());
  h.internal('END.container_gone', gone, { container_removed: gone, port_closed: !(await portOpen()) }, gone ? '' : 'container or port still present');

  // final validation and report
  const verdict = validateManifest({ plan: JSON.parse(readFileSync(h.planPath, 'utf8')), manifestPath: h.manifestPath, comparePath: h.comparePath, stageDir: h.stageDir, expectedPort: PORT });
  const summary = { runId, plan_sha256: h.planSha256, manifest_sha256: sha256(readFileSync(h.manifestPath)), validator_ok: verdict.ok, validator_errors: verdict.errors, stages: verdict.stages,
    cases_total: results.length, cases_passed: results.filter((r) => r.pass).length, cases_failed: results.filter((r) => !r.pass).map((r) => ({ id: r.id, desc: r.desc, failures: r.failures })),
    image: dig.out.trim(), dump_sha256: dumpSha, baseline_counts: BASELINE_COUNTS };
  writeFileSync(`${WORK}/summary.json`, JSON.stringify(summary, null, 1)); writeFileSync(`${WORK}/results.json`, JSON.stringify(results, null, 1));
  for (const f of ['pw.txt', 'pgpass.conf', 'clone.dump']) rmSync(`${WORK}/${f}`, { force: true });
  const dest = join(ROOT, 'evidence', 'uuid_rehearsal', runId); mkdirSync(dirname(dest), { recursive: true }); cpSync(WORK, dest, { recursive: true });
  console.log(JSON.stringify({ runId, validator_ok: verdict.ok, validator_errors: verdict.errors.slice(0, 10), cases_total: summary.cases_total, cases_passed: summary.cases_passed, failed: summary.cases_failed.map((x) => x.id), evidence: dest }));
}
main().catch((e) => { console.error('HARNESS ABORTED:', e.message); process.exitCode = 2; });
