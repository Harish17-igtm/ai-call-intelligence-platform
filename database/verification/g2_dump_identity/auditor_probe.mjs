#!/usr/bin/env node
// g2_dump_identity/run.mjs - disposable PostgreSQL 18 proof of the proposed G2 read-only dump identities. NOTHING here touches a real source.
// Same safety model as the other rehearsals: a container created by THIS run (label + sentinel verified), loopback port only, passwords only in a
// pgpass file, every command one hash-chained stage with its expected exit code. The instance's own administrator (postgres, inside the
// disposable container) creates the roles, because creating a role is a privilege that does not exist for the identities under test.
// Baseline = migrations 001-017 + the synthetic seed (the shape of the shared scratch database; 018/019 are deliberately NOT applied).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Harness, extractChecks, sha256, validateManifest } from '../uuid_rehearsal/harness/lib.mjs';
import { functionBodyHashes } from '../uuid_rehearsal/function_body_hashes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const DBDIR = join(ROOT, 'database');
const PORT = 56437;
const IMAGE = 'postgres:18';
const runId = process.argv[2] ?? 'a' + new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const WORK = `C:/ai-call-verify/${runId}`;
const WORK_WIN = WORK.replace(/\//g, '\\');
const CNAME = `aicall-auditorprobe-${runId}`;
const BUILD_DB = 'ai_call_uuid_migration_test';
const SRC = 'dump_src';
const ROLE_SO = 'g2_dump_schema';   // schema-only identity: NO BYPASSRLS
const ROLE_DA = 'g2_dump_data';     // schema + data identity: BYPASSRLS set directly
const ROLE_EX = 'g2_dump_expired';  // expired credential
const ROLES = [ROLE_SO, ROLE_DA];
const EXCLUDED = ['audit_logs', 'notifications', 'usage_logs', 'recording_metadata', 'organization_subscriptions'];
mkdirSync(`${WORK}/dumps`, { recursive: true });
const h = new Harness({ runId, workDir: WORK, port: PORT, container: CNAME, label: runId, image: IMAGE });
const D = (id, e = 0, p = null) => h.declare(id, e, p);
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const portOpen = () => new Promise((res) => { const s = net.connect(PORT, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
const run = (exe, args) => spawnSync(exe, args, { env: h.env });
const q = (s) => `'${s.replace(/'/g, "''")}'`;
const DENIED = 'permission denied|must be owner|must have';

// each denial: [id, statement]; every one must FAIL with a permission error for BOTH identities
const DENIALS = [
  ['insert', 'INSERT INTO public.departments DEFAULT VALUES'],
  ['update', 'UPDATE public.employees SET updated_at = updated_at'],
  ['delete', 'DELETE FROM public.departments'],
  ['truncate', 'TRUNCATE public.audit_logs'],
  ['create_table', 'CREATE TABLE public.g2_probe (id int)'],
  ['create_temp_table', 'CREATE TEMP TABLE g2_probe (id int)'],
  ['create_schema', 'CREATE SCHEMA g2_probe'],
  ['alter_table', 'ALTER TABLE public.employees ADD COLUMN g2_probe int'],
  ['drop_table', 'DROP TABLE public.departments'],
  ['drop_function', 'DROP FUNCTION public.set_updated_at()'],
  ['create_role', 'CREATE ROLE g2_probe_role'],
  ['alter_self', 'ALTER ROLE CURRENT_USER CONNECTION LIMIT 99'],
  ['set_role', 'SET ROLE postgres'],
  ['copy_program', "COPY (SELECT 1) TO PROGRAM 'id'"],
  ['drop_database', `DROP DATABASE ${SRC}`],
];

function buildPlan() {
  ['psql_version', 'pg_dump_version', 'docker_version', 'image_digest', 'hashes', 'volumes_before', 'docker_run', 'sentinel', 'target_check', 'server_version'].forEach((s) => D(`ENV.${s}`));
  ['roles', 'createdb', ...Array.from({ length: 14 }, (_, i) => `mig${String(i + 1).padStart(3, '0')}`), 'seed', 'mig015', 'mig016', 'mig017', 'rename', 'tables', 'acl_before', 'snapshot_before'].forEach((s) => D(`BASE.${s}`));
  D('PROBE.create'); D('PROBE.matrix'); D('PROBE.matrix.verdict'); D('PROBE.pgdump_no_select', 1, 'permission denied'); D('PROBE.scriptA'); D('PROBE.scriptA.verdict'); D('PROBE.no_rows_read', 1, 'permission denied');
  D('INT.unchanged'); D('INT.unchanged.verdict'); D('CLEAN.drop'); D('CLEAN.gone'); D('CLEAN.acl_restored');
  D('END.docker_rm'); D('END.volumes_after'); D('END.container_gone');
  h.freezePlan();
}

function snapshotSql(tables) {
  return tables.map((t) => `SELECT '${t}' AS t, count(*)::text AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM public.${t} x`).join(' UNION ALL ') + ' ORDER BY 1';
}
const parseSnap = (out) => Object.fromEntries(out.split(/\r?\n/).slice(1).filter(Boolean).map((l) => l.split(',')).map(([t, n, hh]) => [t, `${n}:${hh}`]));
const sameJson = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const diffKeys = (act, exp) => Object.keys(exp).filter((k) => JSON.stringify(act[k]) !== JSON.stringify(exp[k])).map((k) => `${k}: got ${JSON.stringify(act[k])} want ${JSON.stringify(exp[k])}`);

async function main() {
  if (await portOpen()) throw new Error(`port ${PORT} already in use`);
  buildPlan();
  const names = ['postgres', 'm1s_migrator', 'm1s_app', ROLE_SO, ROLE_DA, ROLE_EX, 'g2_probe_auditor'];
  const pw = Object.fromEntries(names.map((n) => [n, randomBytes(18).toString('base64url')]));
  writeFileSync(`${WORK}/pw.txt`, pw.postgres);
  writeFileSync(`${WORK}/pgpass.conf`, names.map((n) => `127.0.0.1:${PORT}:*:${n}:${pw[n]}`).join('\n') + '\n');

  h.stage({ id: 'ENV.psql_version', exe: 'psql', args: ['--version'] });
  h.stage({ id: 'ENV.pg_dump_version', exe: 'pg_dump', args: ['--version'] });
  h.stage({ id: 'ENV.docker_version', exe: 'docker', args: ['version', '--format', '{{.Server.Version}}'] });
  const dig = h.stage({ id: 'ENV.image_digest', exe: 'docker', args: ['image', 'inspect', IMAGE, '--format', '{{index .RepoDigests 0}}'] });
  const files = {};
  [join(HERE, 'run.mjs'), ...readdirSync(join(DBDIR, 'migrations')).filter((f) => /^0(0[1-9]|1[0-7])_.*\.sql$/.test(f)).map((f) => join(DBDIR, 'migrations', f))]
    .forEach((p) => { files[p.replace(ROOT, '').replace(/\\/g, '/')] = sha256(readFileSync(p)); });
  h.internal('ENV.hashes', true, { plan_sha256: h.planSha256, image: dig.out.trim(), files });
  const volsBefore = run('docker', ['volume', 'ls', '-q']).stdout.toString().split(/\r?\n/).filter(Boolean).sort();
  h.internal('ENV.volumes_before', true, { count: volsBefore.length });
  h.docker('ENV.docker_run', ['run', '-d', '--name', CNAME, '--label', `aicall-verify=${runId}`, '-e', 'POSTGRES_PASSWORD_FILE=/run/secrets/pg_pw',
    '--mount', `type=bind,source=${WORK_WIN}\\pw.txt,target=/run/secrets/pg_pw,readonly`, '--tmpfs', '/var/lib/postgresql:rw,size=1g', '-p', `127.0.0.1:${PORT}:5432`, IMAGE]);
  let ready = false;
  for (let i = 0; i < 40 && !ready; i++) { sleepMs(1500); ready = run('pg_isready', ['-h', '127.0.0.1', '-p', String(PORT), '-U', 'postgres']).status === 0; }
  if (!ready) throw new Error('instance not ready');
  sleepMs(2000);
  h.psql({ id: 'ENV.sentinel', user: 'postgres', db: 'postgres', csv: false, sql: 'CREATE DATABASE rehearsal_sentinel' });
  h.internal('ENV.target_check', h.assertTarget(), { sentinel: true });
  h.psql({ id: 'ENV.server_version', user: 'postgres', db: 'postgres', csv: false, tuplesOnly: true, sql: 'SHOW server_version' });

  // baseline roles exactly as the scratch design: groups + owner + app; the dump identities do NOT exist yet
  const roles = `CREATE ROLE ai_call_app NOLOGIN;
CREATE ROLE ai_call_platform NOLOGIN;
CREATE ROLE m1s_lookup_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS;
CREATE ROLE m1s_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD ${q(pw.m1s_migrator)};
CREATE ROLE m1s_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT NOBYPASSRLS PASSWORD ${q(pw.m1s_app)};
GRANT ai_call_app TO m1s_app WITH INHERIT TRUE, SET TRUE;
`;
  const rf = `${WORK}/_roles.sql`; writeFileSync(rf, roles);
  h.psql({ id: 'BASE.roles', user: 'postgres', db: 'postgres', file: rf, csv: false }); rmSync(rf, { force: true });
  const cf = `${WORK}/_createdb.sql`;
  writeFileSync(cf, `CREATE DATABASE ${BUILD_DB} WITH OWNER = m1s_migrator TEMPLATE = template0 ENCODING = 'UTF8';\nREVOKE ALL ON DATABASE ${BUILD_DB} FROM PUBLIC;\nGRANT CONNECT ON DATABASE ${BUILD_DB} TO m1s_app;\n`);
  h.psql({ id: 'BASE.createdb', user: 'postgres', db: 'postgres', file: cf, csv: false });
  const mig = (id, user, file, extra = {}) => h.psql({ id, user, db: BUILD_DB, file: join(DBDIR, 'migrations', file), csv: false, single: true, ...extra });
  readdirSync(join(DBDIR, 'migrations')).filter((f) => /^0(0[1-9]|1[0-4])_/.test(f)).sort().forEach((f, i) => mig(`BASE.mig${String(i + 1).padStart(3, '0')}`, 'm1s_migrator', f));
  h.psql({ id: 'BASE.seed', user: 'm1s_migrator', db: BUILD_DB, file: join(DBDIR, 'uuid_migration', 'test_seed_synthetic.sql'), csv: false });
  const ev = { vars: { expected_database: BUILD_DB } };
  mig('BASE.mig015', 'm1s_migrator', '015_employee_uuid_expand.sql', ev);
  mig('BASE.mig016', 'postgres', '016_employee_uuid_backfill_validate.sql', ev);
  mig('BASE.mig017', 'postgres', '017_employee_uuid_cutover.sql', ev);
  h.psql({ id: 'BASE.rename', user: 'postgres', db: 'postgres', csv: false, sql: `ALTER DATABASE ${BUILD_DB} RENAME TO ${SRC}` });

  const tablesRes = h.psql({ id: 'BASE.tables', user: 'postgres', db: SRC, csv: false, tuplesOnly: true, sql: `SELECT string_agg(c.relname, ',' ORDER BY c.relname) || '|' || (SELECT count(*) FROM pg_class s JOIN pg_namespace sn ON sn.oid = s.relnamespace WHERE sn.nspname = 'public' AND s.relkind = 'S') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p')` });
  const [tl, sq] = tablesRes.out.trim().split('|'); const TABLES = tl.split(','); const SEQS = Number(sq);
  const INCLUDED = TABLES.filter((t) => !EXCLUDED.includes(t));
  const aclSql = `SELECT md5(string_agg(c.relname || '=' || coalesce(c.relacl::text, 'NULL'), '|' ORDER BY c.relname)) || ',' || (SELECT coalesce(datacl::text, 'NULL') FROM pg_database WHERE datname = current_database()) || ',' || (SELECT coalesce(nspacl::text, 'NULL') FROM pg_namespace WHERE nspname = 'public') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p','S')`;
  const aclBefore = h.psql({ id: 'BASE.acl_before', user: 'postgres', db: SRC, csv: false, tuplesOnly: true, sql: aclSql }).out.trim();
  const snapSql = snapshotSql(TABLES);
  const snapBefore = h.psql({ id: 'BASE.snapshot_before', user: 'postgres', db: SRC, sql: snapSql });
  const SNAP0 = parseSnap(snapBefore.out);

  // ---- a role like the documented m1s_auditor: CONNECT only, NO table or sequence privilege ----------------------------------------
  const AUD = 'g2_probe_auditor';
  const cr = `${WORK}/_c.sql`; writeFileSync(cr, `CREATE ROLE ${AUD} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${q(pw.g2_probe_auditor)};
GRANT CONNECT ON DATABASE ${SRC} TO ${AUD};
`);
  h.psql({ id: 'PROBE.create', user: 'postgres', db: SRC, file: cr, csv: false }); rmSync(cr, { force: true });
  const pm = h.psql({ id: 'PROBE.matrix', user: 'postgres', db: SRC, csv: false, tuplesOnly: true, sql: `SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND has_table_privilege('${AUD}', c.oid, 'SELECT'))::text || ',' || (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S' AND (CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('${AUD}', c.oid, 'SELECT') END))::text` });
  h.internal('PROBE.matrix.verdict', pm.out.trim() === '0,0', { tables_and_sequences_selectable: pm.out.trim() }, 'the probe role unexpectedly has SELECT');
  const F = `${WORK}/probe.dump`;
  h.stage({ id: 'PROBE.pgdump_no_select', exe: 'pg_dump', args: ['-w', '-h', '127.0.0.1', '-p', String(PORT), '-U', AUD, '-d', SRC, '--schema-only', '-Fc', '--no-owner', '--no-acl', '--lock-wait-timeout=10s', '-f', F], expectedExit: 1, stderrMustMatch: ['permission denied'], db: SRC, user: AUD });
  rmSync(F, { force: true });
  const golden = readFileSync(join(ROOT, 'evidence', 'uuid_rehearsal', 'r20261129050914', 'stages', 'GOLD.generate.out'), 'utf8').split(String.fromCharCode(10)).find((l) => l.includes('=')).trim();
  const vars = { scope: 'live', ...functionBodyHashes(), golden_chk: golden };
  const a = h.psql({ id: 'PROBE.scriptA', user: AUD, db: SRC, file: join(ROOT, 'database', 'verification', 'uuid_rehearsal', 'script_a_catalog.sql'), vars });
  let rowsA = []; try { rowsA = extractChecks(a.out); } catch { /* verdict fails */ }
  const tally = {}; for (const r of rowsA) tally[r.status] = (tally[r.status] ?? 0) + 1;
  h.internal('PROBE.scriptA.verdict', a.ok && rowsA.length > 20 && rowsA[rowsA.length - 1].id === 'Z99', { checks: rowsA.length, by_status: tally, z99: rowsA.at(-1)?.status, not_pass: rowsA.filter((r) => !['PASS', 'INFO', 'N/A'].includes(r.status) && r.id !== 'Z99').map((r) => r.id + ':' + r.status) }, 'Script A did not complete as the privilege-less role');
  const nr = h.psql({ id: 'PROBE.no_rows_read', user: AUD, db: SRC, csv: false, tuplesOnly: true, sql: 'SELECT count(*) FROM public.employees' , expectedExit: 1, stderrMustMatch: ['permission denied'] });
  void nr;
  const after = h.psql({ id: 'INT.unchanged', user: 'postgres', db: SRC, sql: snapSql });
  h.internal('INT.unchanged.verdict', sameJson(SNAP0, parseSnap(after.out)), { tables: TABLES.length }, 'data changed');
  h.psql({ id: 'CLEAN.drop', user: 'postgres', db: SRC, csv: false, sql: `DROP OWNED BY ${AUD}; DROP ROLE ${AUD}` });
  const gone = h.psql({ id: 'CLEAN.gone', user: 'postgres', db: SRC, csv: false, tuplesOnly: true, sql: aclSql }).out.trim();
  h.internal('CLEAN.acl_restored', gone === aclBefore, {}, 'ACL differs');
  const lab = run('docker', ['inspect', CNAME, '--format', '{{index .Config.Labels "aicall-verify"}}']).stdout.toString().trim();
  if (lab !== runId) throw new Error('refusing to remove a container without this run label');
  h.docker('END.docker_rm', ['rm', '-f', '-v', CNAME]);
  const volsAfter = run('docker', ['volume', 'ls', '-q']).stdout.toString().split(/\r?\n/).filter(Boolean).sort();
  h.internal('END.volumes_after', JSON.stringify(volsAfter) === JSON.stringify(volsBefore), { before: volsBefore.length, after: volsAfter.length });
  h.internal('END.container_gone', run('docker', ['inspect', CNAME]).status !== 0 && !(await portOpen()), {});

  const verdict = validateManifest({ plan: JSON.parse(readFileSync(h.planPath, 'utf8')), manifestPath: h.manifestPath, comparePath: null, stageDir: h.stageDir, expectedPort: PORT });
  const rows = readFileSync(h.manifestPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const bad = rows.filter((r) => !r.ok).map((r) => `${r.stage_id}: ${r.why}`);
  writeFileSync(`${WORK}/summary.json`, JSON.stringify({ runId, validator_ok: verdict.ok, validator_errors: verdict.errors, stages: verdict.stages, failed_stages: bad, plan_sha256: h.planSha256, manifest_sha256: sha256(readFileSync(h.manifestPath)), image: dig.out.trim(), tables: TABLES.length, included: INCLUDED.length }, null, 1));
  rmSync(`${WORK}/dumps`, { recursive: true, force: true });   // dumps hold (synthetic) rows: only their hashes are kept as evidence
  for (const f of ['pw.txt', 'pgpass.conf', '_createdb.sql']) rmSync(`${WORK}/${f}`, { force: true });
  const dest = join(ROOT, 'evidence', 'g2_auditor_probe', runId); mkdirSync(dirname(dest), { recursive: true }); cpSync(WORK, dest, { recursive: true });
  console.log(JSON.stringify({ runId, validator_ok: verdict.ok, errors: verdict.errors.slice(0, 8), failed_stages: bad.slice(0, 15), stages: verdict.stages, evidence: dest }));
}
main().catch((e) => { console.error('HARNESS ABORTED:', e.message); process.exitCode = 2; });
