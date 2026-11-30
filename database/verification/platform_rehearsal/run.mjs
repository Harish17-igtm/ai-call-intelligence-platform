#!/usr/bin/env node
// platform_rehearsal/run.mjs - disposable PostgreSQL 18 rehearsal of the Super Admin database layer (designs D7, D8, D9, D10).
// Same safety model as uuid_rehearsal: a new container created by this run (label + sentinel verified before every destructive step),
// loopback port only, secrets in files, nothing printed, every stage hash-chained with expected AND observed exit codes.
// Stages: roles -> baseline 001-017 -> 018 (D7) -> 019 (D9) -> rename -> D8 login + verifier -> fixtures -> identity/audit SQL tests as
// real logins -> rollback and re-apply tests on copies -> the TypeScript integration test (real pools, repository, grants, trigger).
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Harness, extractChecks, sha256 } from '../uuid_rehearsal/harness/lib.mjs';
import { E2E_STAGE_IDS, runE2E } from './e2e.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const DBDIR = join(ROOT, 'database');
const BACKEND = join(ROOT, 'backend');
const PORT = 56433;
const IMAGE = 'postgres:18';
const runId = process.argv[2] ?? 'p' + new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const WORK = `C:/ai-call-verify/${runId}`;
const WORK_WIN = WORK.replace(/\//g, '\\');
const CNAME = `aicall-platform-${runId}`;
const BUILD_DB = 'ai_call_uuid_migration_test';
const DB = 'platform_rehearsal';
mkdirSync(WORK, { recursive: true });
const h = new Harness({ runId, workDir: WORK, port: PORT, container: CNAME, label: runId, image: IMAGE });
const D = (id, e = 0, p = null) => h.declare(id, e, p);
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const portOpen = () => new Promise((res) => { const s = net.connect(PORT, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
const run = (exe, args) => spawnSync(exe, args, { env: h.env });
const LOGINS = ['postgres', 'm1s_migrator', 'm1s_app', 'm1s_auditor', 'verifier_nb', 't_platform_noinherit', 't_platform_nobypass', 't_platform_and_app', 't_platform_setrole', 'm1s_platform'];

// ---- SQL-level test tables (each: one psql stage; successes also get an internal verdict stage) -----------------------------------
const HELPERS = `SELECT public.app_is_platform_identity()::text || ',' || public.app_is_tenant_identity()::text`;
const identityTests = [
  ['I01', 'm1s_platform', HELPERS, { out: 'true,false' }],
  ['I02', 'm1s_app', HELPERS, { out: 'false,true' }],
  ['I03', 'postgres', HELPERS, { out: 'false,false' }],
  ['I04', 'm1s_migrator', HELPERS, { out: 'false,false' }],   // the migration owner owns the helpers, so it can run them, and is neither identity
  ['I05', 'verifier_nb', HELPERS, { fail: 'permission denied for function' }],
  ['I06', 't_platform_noinherit', HELPERS, { fail: 'permission denied for function' }],
  ['I07', 't_platform_nobypass', HELPERS, { out: 'false,false' }],
  ['I08', 't_platform_and_app', HELPERS, { out: 'false,false' }],
  ['I09', 't_platform_setrole', `SET ROLE ai_call_platform; ${HELPERS}`, { out: 'false,false' }],
  ['I10', 'm1s_platform', 'SET ROLE ai_call_platform', { fail: 'permission denied to set role' }],
  ['I11', 'm1s_app', `SET ROLE ai_call_app; ${HELPERS}`, { out: 'false,false' }],
];
const auditTests = (superId, adminId) => [
  ['A01', 'm1s_platform', `INSERT INTO public.audit_logs (organization_id, actor_type, action) VALUES (NULL, 'system', 'it.system_event')`, { ok: true }],
  ['A02', 'm1s_app', `INSERT INTO public.audit_logs (organization_id, actor_type, action) VALUES (NULL, 'system', 'it.tenant_attempt')`, { fail: 'Only the platform identity' }],
  ['A03', 'postgres', `INSERT INTO public.audit_logs (organization_id, actor_type, action) VALUES (NULL, 'system', 'it.superuser_attempt')`, { fail: 'Audit records may only be written by the tenant application identity or the platform identity' }],
  ['A04', 'm1s_migrator', `INSERT INTO public.audit_logs (organization_id, actor_type, action) VALUES ('uuidtest_org_a', 'system', 'it.owner_attempt')`, { fail: 'Audit records may only be written by the tenant application identity or the platform identity' }],
  ['A05', 'm1s_platform', `SELECT set_config('app.current_user_id', '${superId}', true); INSERT INTO public.audit_logs (organization_id, actor_type, user_id, action) VALUES (NULL, 'user', ${superId}, 'it.platform_user_event')`, { ok: true }],
  ['A06', 'm1s_platform', `SELECT set_config('app.current_user_id', '${adminId}', true); INSERT INTO public.audit_logs (organization_id, actor_type, user_id, action) VALUES (NULL, 'user', ${adminId}, 'it.platform_wrong_actor')`, { fail: 'must be attributed to a SUPER_ADMIN' }],
  ['A07', 'm1s_platform', `INSERT INTO public.audit_logs (organization_id, actor_type, user_id, action) VALUES (NULL, 'user', ${superId}, 'it.platform_no_context')`, { fail: 'must match the authenticated user context' }],
  ['A08', 'm1s_app', `SELECT set_config('app.current_organization_id', 'uuidtest_org_a', true), set_config('app.current_user_id', '${adminId}', true); INSERT INTO public.audit_logs (organization_id, actor_type, user_id, action) VALUES ('uuidtest_org_a', 'user', ${adminId}, 'it.tenant_event')`, { ok: true }],
  ['A09', 'm1s_app', `SELECT set_config('app.current_organization_id', 'uuidtest_org_a', true), set_config('app.current_user_id', '${adminId}', true); INSERT INTO public.audit_logs (organization_id, actor_type, user_id, action) VALUES ('uuidtest_org_b', 'user', ${adminId}, 'it.tenant_cross_org')`, { fail: 'row-level security|does not belong' }],
  ['A10', 'm1s_platform', `UPDATE public.audit_logs SET description = 'x'`, { fail: 'permission denied' }],
  ['A11', 'm1s_app', `SELECT set_config('app.current_organization_id', 'uuidtest_org_a', true); UPDATE public.audit_logs SET description = 'x'`, { fail: 'permission denied|append-only' }],
];

function buildPlan() {
  ['psql_version', 'docker_version', 'image_digest', 'hashes', 'volumes_before', 'docker_run', 'sentinel', 'target_check'].forEach((s) => D(`ENV.${s}`));
  ['roles', 'createdb', ...Array.from({ length: 14 }, (_, i) => `mig${String(i + 1).padStart(3, '0')}`), 'seed', 'mig015', 'mig016', 'mig017', 'mig018', 'mig019', 'mig020', 'rename'].forEach((s) => D(`BASE.${s}`));
  ['create', 'password', 'verify', 'verify.check'].forEach((s) => D(`D8.${s}`));
  ['fixtures', 'super_id', 'admin_id'].forEach((s) => D(`FIX.${s}`));
  for (const [id, , , exp] of identityTests) { D(`SQL.${id}`, exp.fail ? 1 : 0, exp.fail ?? null); if (!exp.fail) D(`SQL.${id}.check`); }
  for (const [id, , , exp] of auditTests('0', '0')) { D(`SQL.${id}`, exp.fail ? 1 : 0, exp.fail ?? null); if (!exp.fail) D(`SQL.${id}.check`); }
  D('SQL.A_audit_rows'); D('SQL.A_audit_rows.check');
  ['copy', 'rollback020', 'check020', 'check020.verdict', 'rollback019', 'rollback018', 'check', 'check.verdict', 'reapply018', 'reapply019', 'reapply020', 'check3', 'check3.verdict', 'check2', 'check2.verdict', 'discard', 'discard_verify'].forEach((s) => D(`RB.${s}`));
  D('TS.integration'); D('TS.integration.verdict');
  E2E_STAGE_IDS.forEach((id) => D(id));
  D('END.docker_rm'); D('END.volumes_after'); D('END.container_gone');
  h.freezePlan();
}

async function main() {
  if (await portOpen()) throw new Error(`port ${PORT} already in use`);
  buildPlan();
  const pw = Object.fromEntries(LOGINS.map((n) => [n, randomBytes(18).toString('base64url')]));
  writeFileSync(`${WORK}/pw.txt`, pw.postgres);
  writeFileSync(`${WORK}/pgpass.conf`, LOGINS.map((n) => `127.0.0.1:${PORT}:*:${n}:${pw[n]}`).join('\n') + '\n');

  h.stage({ id: 'ENV.psql_version', exe: 'psql', args: ['--version'] });
  h.stage({ id: 'ENV.docker_version', exe: 'docker', args: ['version', '--format', '{{.Server.Version}}'] });
  const dig = h.stage({ id: 'ENV.image_digest', exe: 'docker', args: ['image', 'inspect', IMAGE, '--format', '{{index .RepoDigests 0}}'] });
  const files = {};
  [join(HERE, 'run.mjs'), join(DBDIR, 'provisioning', 'D8_platform_login.sql'), join(DBDIR, 'provisioning', 'D8_platform_login_verify.sql'),
    join(HERE, 'e2e.mjs'), join(BACKEND, 'tests', 'integration', 'platform-database.integration.test.ts'), join(BACKEND, 'src', 'modules', 'platform', 'platform.repository.ts'), join(BACKEND, 'src', 'database', 'connection.ts'),
    ...readdirSync(join(DBDIR, 'migrations')).filter((f) => f.endsWith('.sql')).map((f) => join(DBDIR, 'migrations', f)),
    ...readdirSync(join(DBDIR, 'rollback')).map((f) => join(DBDIR, 'rollback', f))].forEach((p) => { files[p.replace(ROOT, '').replace(/\\/g, '/')] = sha256(readFileSync(p)); });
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

  // roles: the scratch roles (as in M1R_provision_scratch_roles.sql) + the two groups + LOGIN roles for the identity tests
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  const login = (n, extra) => `CREATE ROLE ${n} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION ${extra} PASSWORD ${q(pw[n])};`;
  const roles = `CREATE ROLE ai_call_app NOLOGIN;
CREATE ROLE ai_call_platform NOLOGIN;
CREATE ROLE m1s_lookup_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS;
${login('m1s_migrator', 'NOINHERIT NOBYPASSRLS')}
${login('m1s_app', 'INHERIT NOBYPASSRLS')} GRANT ai_call_app TO m1s_app WITH INHERIT TRUE, SET TRUE;
${login('m1s_auditor', 'NOINHERIT NOBYPASSRLS')}
${login('verifier_nb', 'INHERIT NOBYPASSRLS')}
${login('t_platform_noinherit', 'NOINHERIT BYPASSRLS')} GRANT ai_call_platform TO t_platform_noinherit WITH INHERIT FALSE, SET FALSE;
${login('t_platform_nobypass', 'INHERIT NOBYPASSRLS')} GRANT ai_call_platform TO t_platform_nobypass WITH INHERIT TRUE, SET FALSE;
${login('t_platform_and_app', 'INHERIT BYPASSRLS')} GRANT ai_call_platform TO t_platform_and_app WITH INHERIT TRUE, SET FALSE; GRANT ai_call_app TO t_platform_and_app WITH INHERIT TRUE, SET FALSE;
${login('t_platform_setrole', 'INHERIT BYPASSRLS')} GRANT ai_call_platform TO t_platform_setrole WITH INHERIT TRUE, SET TRUE;
`;
  const rf = `${WORK}/_roles.sql`; writeFileSync(rf, roles);
  h.psql({ id: 'BASE.roles', user: 'postgres', db: 'postgres', file: rf, csv: false }); rmSync(rf, { force: true });
  const cf = `${WORK}/_createdb.sql`;
  writeFileSync(cf, `CREATE DATABASE ${BUILD_DB} WITH OWNER = m1s_migrator TEMPLATE = template0 ENCODING = 'UTF8';
REVOKE ALL ON DATABASE ${BUILD_DB} FROM PUBLIC;
GRANT CONNECT ON DATABASE ${BUILD_DB} TO m1s_app, m1s_auditor, verifier_nb, t_platform_noinherit, t_platform_nobypass, t_platform_and_app, t_platform_setrole;
`);
  h.psql({ id: 'BASE.createdb', user: 'postgres', db: 'postgres', file: cf, csv: false });
  const mig = (id, user, file, extra = {}) => h.psql({ id, user, db: BUILD_DB, file: join(DBDIR, 'migrations', file), csv: false, single: true, ...extra });
  readdirSync(join(DBDIR, 'migrations')).filter((f) => /^0(0[1-9]|1[0-4])_/.test(f)).sort().forEach((f, i) => mig(`BASE.mig${String(i + 1).padStart(3, '0')}`, 'm1s_migrator', f));
  h.psql({ id: 'BASE.seed', user: 'm1s_migrator', db: BUILD_DB, file: join(DBDIR, 'uuid_migration', 'test_seed_synthetic.sql'), csv: false });
  const ev = { vars: { expected_database: BUILD_DB } };
  mig('BASE.mig015', 'm1s_migrator', '015_employee_uuid_expand.sql', ev);
  mig('BASE.mig016', 'postgres', '016_employee_uuid_backfill_validate.sql', ev);   // see uuid_rehearsal: 016 needs an RLS-bypassing executor
  mig('BASE.mig017', 'postgres', '017_employee_uuid_cutover.sql', ev);
  mig('BASE.mig018', 'm1s_migrator', '018_platform_identity_helper.sql');
  mig('BASE.mig019', 'm1s_migrator', '019_platform_least_privilege_grants.sql');
  mig('BASE.mig020', 'm1s_migrator', '020_super_admin_provisioning.sql');
  h.psql({ id: 'BASE.rename', user: 'postgres', db: 'postgres', csv: false, sql: `ALTER DATABASE ${BUILD_DB} RENAME TO ${DB}` });

  // D8: provision the dedicated platform login with the repository script, set its password interactively-equivalent (generated file), verify it
  h.psql({ id: 'D8.create', user: 'postgres', db: DB, file: join(DBDIR, 'provisioning', 'D8_platform_login.sql'), csv: false, vars: { platform_login: 'm1s_platform', target_database: DB, valid_until: new Date(Date.now() + 90 * 86400000).toISOString() } });
  const pf = `${WORK}/_pw.sql`; writeFileSync(pf, `ALTER ROLE m1s_platform PASSWORD ${q(pw.m1s_platform)};\n`);
  h.psql({ id: 'D8.password', user: 'postgres', db: DB, file: pf, csv: false }); rmSync(pf, { force: true });
  const v = h.psql({ id: 'D8.verify', user: 'postgres', db: DB, file: join(DBDIR, 'provisioning', 'D8_platform_login_verify.sql'), vars: { platform_login: 'm1s_platform' } });
  const vrows = v.out.split(/\r?\n/).filter((l) => /^P\d\d,|^Z99,/.test(l));
  const vok = vrows.length === 14 && vrows.every((l) => /,PASS$/.test(l));
  h.internal('D8.verify.check', vok, { rows: vrows.length, all_pass: vok, lines: vrows }, vok ? '' : 'D8 verification did not pass');

  // fixtures (superuser, disposable): a Super Admin, a suspended Super Admin, a plan and a current subscription
  const fix = `${WORK}/_fixtures.sql`;
  writeFileSync(fix, `INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status)
SELECT NULL, role_id, v.n, v.e, 'FAKE-hash-not-a-real-credential', v.s FROM public.roles, (VALUES ('IT Super Admin','it.super@example.test','active'),('IT Suspended Super Admin','it.suspended@example.test','suspended')) v(n,e,s) WHERE role_code = 'SUPER_ADMIN';
INSERT INTO public.subscription_plans (plan_code, plan_name, status, max_employees, monthly_ai_analyses, retention_days) VALUES ('IT-FIXTURE', 'IT fixture plan', 'active', 20, 100, 60);
INSERT INTO public.organization_subscriptions (organization_id, plan_id, status, start_date, max_employees, monthly_ai_analyses, retention_days)
SELECT 'uuidtest_org_a', plan_id, 'active', current_date, 20, 100, 60 FROM public.subscription_plans WHERE plan_code = 'IT-FIXTURE';
`);
  h.psql({ id: 'FIX.fixtures', user: 'postgres', db: DB, file: fix, csv: false });
  const superId = h.psql({ id: 'FIX.super_id', user: 'postgres', db: DB, csv: false, tuplesOnly: true, sql: "SELECT user_id FROM public.users WHERE email = 'it.super@example.test'" }).out.trim();
  const adminId = h.psql({ id: 'FIX.admin_id', user: 'postgres', db: DB, csv: false, tuplesOnly: true, sql: "SELECT user_id FROM public.users WHERE email = 'uuid.admin.a@example.test'" }).out.trim();

  // identity and audit-trigger tests as REAL logins
  const sqlTest = ([id, user, sql, exp]) => {
    // psql -c exits 1 on a failed statement (3 is for -f scripts)
    if (exp.fail) { h.psql({ id: `SQL.${id}`, user, db: DB, csv: false, tuplesOnly: true, sql, expectedExit: 1, stderrMustMatch: [exp.fail] }); return; }
    const r = h.psql({ id: `SQL.${id}`, user, db: DB, csv: false, tuplesOnly: true, sql });
    const got = r.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? '';
    const ok = exp.out === undefined ? true : got === exp.out;
    h.internal(`SQL.${id}.check`, ok, { login: user, expected: exp.out ?? '(statement succeeded)', observed: got }, ok ? '' : `expected ${exp.out}, observed ${got}`);
  };
  identityTests.forEach(sqlTest); auditTests(superId, adminId).forEach(sqlTest);
  const ar = h.psql({ id: 'SQL.A_audit_rows', user: 'postgres', db: DB, csv: false, tuplesOnly: true, sql: "SELECT string_agg(action, ',' ORDER BY action) FROM public.audit_logs" }).out.trim();
  const arOk = ar === 'it.platform_user_event,it.system_event,it.tenant_event';
  h.internal('SQL.A_audit_rows.check', arOk, { observed: ar, expected: 'only the three accepted audit rows exist' }, arOk ? '' : 'unexpected audit rows');

  // rollbacks and re-apply on a copy (the original stays untouched)
  h.createCopy('RB.copy', DB, 'case_rb');
  h.psql({ id: 'RB.rollback020', user: 'm1s_migrator', db: 'case_rb', file: join(DBDIR, 'rollback', 'rollback_020_super_admin_provisioning.sql'), csv: false, single: true });
  const PROV = "to_regprocedure('public.platform_create_organization(text,text,text,text,text,text)') IS NOT NULL, to_regprocedure('public.platform_assign_subscription(text,bigint,date,date,text)') IS NOT NULL, to_regprocedure('public.platform_update_subscription(text,boolean,date,boolean,date,text)') IS NOT NULL, to_regprocedure('public.platform_provisioning_caller_ok()') IS NOT NULL, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'must_change_password')";
  const chk020 = h.psql({ id: 'RB.check020', user: 'postgres', db: 'case_rb', csv: false, tuplesOnly: true, sql: `SELECT concat_ws(',', ${PROV.split(', ').map((e) => `(${e})::text`).join(', ')})` });
  const rb020 = chk020.out.trim() === 'false,false,false,false,false';
  h.internal('RB.check020.verdict', rb020, { observed: chk020.out.trim(), expected: 'false,false,false,false,false (the three functions, the caller check and the column are gone)' }, rb020 ? '' : 'rollback of 020 left objects behind');
  h.psql({ id: 'RB.rollback019', user: 'postgres', db: 'case_rb', file: join(DBDIR, 'rollback', 'rollback_019_platform_least_privilege_grants.sql'), csv: false, single: true });
  h.psql({ id: 'RB.rollback018', user: 'postgres', db: 'case_rb', file: join(DBDIR, 'rollback', 'rollback_018_platform_identity_helper.sql'), csv: false, single: true });
  const m014 = readFileSync(join(DBDIR, 'migrations', '014_create_platform_audit_controls.sql'), 'utf8').replace(/\r/g, '');
  const body014 = /CREATE FUNCTION public\.audit_logs_validate_actor\(\)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/.exec(m014)?.[1] ?? '';
  const md5 = createHash('md5').update(body014).digest('hex');
  const chk = h.psql({ id: 'RB.check', user: 'postgres', db: 'case_rb', csv: false, tuplesOnly: true,
    sql: `SELECT (md5(replace(prosrc, E'\\r', '')) = '${md5}')::text || ',' || (to_regprocedure('public.app_is_platform_identity()') IS NULL)::text || ',' || has_table_privilege('ai_call_platform','public.users','UPDATE')::text || ',' || has_column_privilege('ai_call_platform','public.users','password_hash','SELECT')::text FROM pg_proc WHERE oid = 'public.audit_logs_validate_actor()'::regprocedure` });
  const rb1 = chk.out.trim() === 'true,true,true,true';
  h.internal('RB.check.verdict', rb1, { observed: chk.out.trim(), expected: 'true,true,true,true (014 function restored, helpers gone, broad 012 grants back)' }, rb1 ? '' : 'rollback did not restore the 014/012 state');
  h.psql({ id: 'RB.reapply018', user: 'm1s_migrator', db: 'case_rb', file: join(DBDIR, 'migrations', '018_platform_identity_helper.sql'), csv: false, single: true });
  h.psql({ id: 'RB.reapply019', user: 'm1s_migrator', db: 'case_rb', file: join(DBDIR, 'migrations', '019_platform_least_privilege_grants.sql'), csv: false, single: true });
  h.psql({ id: 'RB.reapply020', user: 'm1s_migrator', db: 'case_rb', file: join(DBDIR, 'migrations', '020_super_admin_provisioning.sql'), csv: false, single: true });
  const chk3 = h.psql({ id: 'RB.check3', user: 'postgres', db: 'case_rb', csv: false, tuplesOnly: true, sql: `SELECT concat_ws(',', ${PROV.split(', ').map((e) => `(${e})::text`).join(', ')}, has_function_privilege('ai_call_platform', 'public.platform_create_organization(text,text,text,text,text,text)', 'EXECUTE')::text, has_function_privilege('ai_call_app', 'public.platform_create_organization(text,text,text,text,text,text)', 'EXECUTE')::text, has_function_privilege('public', 'public.platform_create_organization(text,text,text,text,text,text)', 'EXECUTE')::text)` });
  const rb3 = chk3.out.trim() === 'true,true,true,true,true,true,false,false';
  h.internal('RB.check3.verdict', rb3, { observed: chk3.out.trim(), expected: 'true x5 (objects back), then EXECUTE: platform yes, tenant no, PUBLIC no' }, rb3 ? '' : 're-apply of 020 did not restore the objects and privileges');
  const chk2 = h.psql({ id: 'RB.check2', user: 'postgres', db: 'case_rb', csv: false, tuplesOnly: true,
    sql: `SELECT (to_regprocedure('public.app_is_platform_identity()') IS NOT NULL)::text || ',' || has_column_privilege('ai_call_platform','public.users','password_hash','SELECT')::text || ',' || has_table_privilege('ai_call_platform','public.users','UPDATE')::text` });
  const rb2 = chk2.out.trim() === 'true,false,false';
  h.internal('RB.check2.verdict', rb2, { observed: chk2.out.trim(), expected: 'true,false,false (helpers back, no password_hash access, no broad UPDATE)' }, rb2 ? '' : 're-apply did not restore the 018/019 state');
  h.dropDb('RB.discard', 'case_rb'); h.internal('RB.discard_verify', !h.dbExists('case_rb'), { database: 'case_rb' });

  // the TypeScript integration test: real pools, repository, grants and audit trigger
  const out = `${WORK}/vitest-platform.json`;
  const env = { AICIP_PLATFORM_DB_TESTS: DB, AICIP_VERIFIER_NB_PASSWORD: pw.verifier_nb, NODE_ENV: 'test', DB_HOST: '127.0.0.1', DB_PORT: String(PORT), DB_NAME: DB,
    DB_APP_USER: 'm1s_app', DB_APP_PASSWORD: pw.m1s_app, DB_PLATFORM_USER: 'm1s_platform', DB_PLATFORM_PASSWORD: pw.m1s_platform,
    JWT_SECRET: randomBytes(32).toString('hex'), PLATFORM_JWT_SECRET: randomBytes(32).toString('hex'), PLATFORM_RATE_LIMIT_HMAC_SECRET: randomBytes(32).toString('hex'),
    JWT_ACCESS_EXPIRES_IN: '15m', JWT_REFRESH_EXPIRES_IN: '7d', CORS_ORIGIN: 'http://localhost:3000', S3_BUCKET: 'unused-bucket', REDIS_PASSWORD: '' };
  const ts = h.stage({ id: 'TS.integration', exe: process.execPath, cwd: BACKEND, env,
    args: [join(BACKEND, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--pool=vmThreads', 'tests/integration/platform-database.integration.test.ts', '--reporter=json', `--outputFile=${out}`] });
  let summary = {}; try { summary = JSON.parse(readFileSync(out, 'utf8')); } catch { /* verdict below fails */ }
  const tsOk = ts.exit === 0 && summary.numFailedTests === 0 && summary.numPendingTests === 0 && summary.numTotalTests === 62;
  h.internal('TS.integration.verdict', tsOk, { total: summary.numTotalTests, passed: summary.numPassedTests, failed: summary.numFailedTests, skipped_or_pending: summary.numPendingTests,
    failures: (summary.testResults ?? []).flatMap((f) => f.assertionResults.filter((a) => a.status === 'failed').map((a) => a.fullName)).slice(0, 15) }, tsOk ? '' : 'integration test did not pass completely');

  await runE2E({ h, WORK, DB, PORT, BACKEND, ROOT, pw, runId, sleepMs, volumesBefore: volsBefore });

  const lab = run('docker', ['inspect', CNAME, '--format', '{{index .Config.Labels "aicall-verify"}}']).stdout.toString().trim();
  if (lab !== runId) throw new Error('refusing to remove a container without this run label');
  h.docker('END.docker_rm', ['rm', '-f', '-v', CNAME]);
  const volsAfter = run('docker', ['volume', 'ls', '-q']).stdout.toString().split(/\r?\n/).filter(Boolean).sort();
  h.internal('END.volumes_after', JSON.stringify(volsAfter) === JSON.stringify(volsBefore), { before: volsBefore.length, after: volsAfter.length });
  h.internal('END.container_gone', run('docker', ['inspect', CNAME]).status !== 0 && !(await portOpen()), {});

  const verdict = (await import('../uuid_rehearsal/harness/lib.mjs')).validateManifest({ plan: JSON.parse(readFileSync(h.planPath, 'utf8')), manifestPath: h.manifestPath, comparePath: null, stageDir: h.stageDir, expectedPort: PORT });
  const rows = readFileSync(h.manifestPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const bad = rows.filter((r) => !r.ok).map((r) => `${r.stage_id}: ${r.why}`);
  writeFileSync(`${WORK}/summary.json`, JSON.stringify({ runId, validator_ok: verdict.ok, validator_errors: verdict.errors, stages: verdict.stages, failed_stages: bad, plan_sha256: h.planSha256, manifest_sha256: sha256(readFileSync(h.manifestPath)), image: dig.out.trim(), integration: { total: summary.numTotalTests, passed: summary.numPassedTests, failed: summary.numFailedTests } }, null, 1));
  for (const f of ['pw.txt', 'pgpass.conf', '_createdb.sql']) rmSync(`${WORK}/${f}`, { force: true });
  const dest = join(ROOT, 'evidence', 'platform_rehearsal', runId); mkdirSync(dirname(dest), { recursive: true }); cpSync(WORK, dest, { recursive: true });
  console.log(JSON.stringify({ runId, validator_ok: verdict.ok, errors: verdict.errors.slice(0, 8), failed_stages: bad.slice(0, 12), integration: { total: summary.numTotalTests, passed: summary.numPassedTests, failed: summary.numFailedTests }, evidence: dest }));
}
main().catch((e) => { console.error('HARNESS ABORTED:', e.message); process.exitCode = 2; });
