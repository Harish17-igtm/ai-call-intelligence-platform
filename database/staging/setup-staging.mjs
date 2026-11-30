#!/usr/bin/env node
// setup-staging.mjs - builds a NEW, ISOLATED local non-production staging stack (approved target: "new local staging DB", never production and never
// ai_call_m1_scratch): its own Docker PostgreSQL 18 container + named volume, its own Redis container, its own database and roles.
//   node database/staging/setup-staging.mjs
// Steps: roles -> database -> migrations 001-017 -> reference roles rows -> login lookup ownership -> 018 -> 019 -> D8 platform login (+ verifier)
// -> initial Super Admin and a demo tenant admin (passwords hashed by the application's own function) -> backend environment file.
// Secrets (generated here, never printed, never in the repository) go to C:/ai-call-staging/secrets (current Windows user only).
// It refuses to run if any of its containers, its volume, its secrets or its ports already exist: it never touches existing data and never deletes a volume.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const DBDIR = join(ROOT, 'database');
const BACKEND = join(ROOT, 'backend');
export const BASE = 'C:/ai-call-staging';
export const SEC = `${BASE}/secrets`;
const LOGS = `${BASE}/logs`;
const PG_C = 'aicall-staging-pg'; const PG_VOL = 'aicall-staging-pgdata'; const REDIS_C = 'aicall-staging-redis';
const PG_PORT = 56500; const REDIS_PORT = 56501; const API_PORT = 4010; const WEB_PORT = 3010;
const DB = 'ai_call_staging';
const SUPER_EMAIL = 'superadmin@ai-call-staging.example'; const TENANT_ORG_CODE = 'STG-DEMO'; const TENANT_EMAIL = 'demo.admin@ai-call-staging.example';
const runId = 's' + new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const steps = [];
const STATE = `${SEC}/_state.json`;   // resume support: finished steps and the generated secrets (protected folder; removed when the setup finishes)
const RESUME = process.argv.includes('--resume');
let done = new Set();
let stateSecrets = {};
const persist = () => writeFileSync(STATE, JSON.stringify({ done: [...done], secrets: stateSecrets }));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const rand = (n = 24) => randomBytes(n).toString('base64url');
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const winPath = (p) => p.replace(/\//g, '\\');

function run(exe, args, { input, env, cwd } = {}) {
  const r = spawnSync(exe, args, { input, cwd, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, out: (r.stdout ?? '').toString(), err: (r.stderr ?? '').toString() };
}
function step(name, fn) {
  if (done.has(name)) { steps.push({ step: name, ok: true, detail: 'skipped (already done)' }); console.log(`skip ${name}`); return; }
  try { const detail = fn(); steps.push({ step: name, ok: true, detail: detail ?? '' }); console.log(`ok   ${name}${detail ? ' - ' + detail : ''}`); done.add(name); persist(); }
  catch (e) { steps.push({ step: name, ok: false, detail: String(e.message).slice(0, 400) }); console.error(`FAIL ${name}: ${String(e.message).slice(0, 400)}`); writeEvidence(false); process.exit(1); }
}
const portOpen = (port) => new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function writeEvidence(ok) {
  const dir = join(ROOT, 'evidence', 'staging', runId); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'setup.json'), JSON.stringify({ runId, ok, finished: new Date().toISOString(), steps, target: { database: DB, postgresContainer: PG_C, redisContainer: REDIS_C, ports: { postgres: PG_PORT, redis: REDIS_PORT, api: API_PORT, web: WEB_PORT } } }, null, 1));
  return dir;
}

async function main() {
  // ---- refuse anything that already exists -----------------------------------------------------------------------------------
  const exists = (a) => run('docker', a).status === 0;
  if (RESUME) {
    if (!existsSync(STATE) || existsSync(`${SEC}/staging.env`)) throw new Error('nothing to resume (no state file, or the setup already finished)');
    const st = JSON.parse(readFileSync(STATE, 'utf8')); done = new Set(st.done); stateSecrets = st.secrets;
  } else {
    if (exists(['inspect', PG_C]) || exists(['inspect', REDIS_C]) || exists(['volume', 'inspect', PG_VOL]) || existsSync(`${SEC}/staging.env`)) throw new Error('the staging stack (container, volume or secrets) already exists; refusing to touch it');
    for (const p of [PG_PORT, REDIS_PORT, API_PORT]) if (await portOpen(p)) throw new Error(`port ${p} is already in use; refusing to start`);
  }
  mkdirSync(SEC, { recursive: true }); mkdirSync(LOGS, { recursive: true });
  const who = process.env['USERNAME'] ?? '';
  if (who !== '') run('icacls', [winPath(SEC), '/inheritance:r', '/grant:r', `${who}:(OI)(CI)F`]);   // only the current Windows user can read the secrets

  if (!RESUME) {
    stateSecrets = {
      pw: { postgres: rand(), m1s_migrator: rand(), m1s_app: rand(), m1s_platform: rand(), super: rand(18), tenant: rand(18) },
      jwt: { tenant: randomBytes(32).toString('hex'), platform: randomBytes(32).toString('hex'), hmac: randomBytes(32).toString('hex') },
    };
    writeFileSync(`${SEC}/pg_admin_pw.txt`, stateSecrets.pw.postgres);
    writeFileSync(`${SEC}/pgpass.conf`, ['postgres', 'm1s_migrator'].map((u) => `127.0.0.1:${PG_PORT}:*:${u}:${stateSecrets.pw[u]}`).join('\n') + '\n');
    persist();
  }
  const { pw, jwt } = stateSecrets;
  const env = { PGPASSFILE: `${SEC}/pgpass.conf`, PGCLIENTENCODING: 'UTF8' };
  const psql = (user, db, args, input) => run('psql', ['-X', '-w', '-h', '127.0.0.1', '-p', String(PG_PORT), '-U', user, '-d', db, '-v', 'ON_ERROR_STOP=1', ...args], { env, input });
  const sql = (user, db, text) => { const r = psql(user, db, ['-At'], text); if (r.status !== 0) throw new Error(`psql as ${user}: ${r.err.trim().split('\n').slice(-2).join(' | ')}`); return r.out.trim(); };
  const file = (user, db, path, vars = {}, single = true) => {
    const r = psql(user, db, [...(single ? ['--single-transaction'] : []), ...Object.entries(vars).flatMap(([k, v]) => ['-v', `${k}=${v}`]), '-f', path]);
    if (r.status !== 0) throw new Error(`${path.split('/').pop()} as ${user}: ${r.err.trim().split('\n').slice(-3).join(' | ')}`);
  };

  step('docker volume and PostgreSQL 18 container', () => {
    if (run('docker', ['volume', 'create', '--label', 'aicall-staging=1', PG_VOL]).status !== 0) throw new Error('volume create failed');
    const r = run('docker', ['run', '-d', '--name', PG_C, '--label', 'aicall-staging=1', '-e', 'POSTGRES_PASSWORD_FILE=/run/secrets/pg_pw',
      '--mount', `type=bind,source=${winPath(SEC)}\\pg_admin_pw.txt,target=/run/secrets/pg_pw,readonly`, '-v', `${PG_VOL}:/var/lib/postgresql`, '-p', `127.0.0.1:${PG_PORT}:5432`, 'postgres:18']);
    if (r.status !== 0) throw new Error('postgres container failed: ' + r.err.slice(0, 200));
    let ready = false;
    for (let i = 0; i < 60 && !ready; i += 1) { sleep(1500); ready = run('pg_isready', ['-h', '127.0.0.1', '-p', String(PG_PORT), '-U', 'postgres']).status === 0; }
    if (!ready) throw new Error('postgres not ready');
    sleep(2500);
    return sql('postgres', 'postgres', 'SHOW server_version');
  });

  step('roles', () => {
    sql('postgres', 'postgres', `CREATE ROLE ai_call_app NOLOGIN; CREATE ROLE ai_call_platform NOLOGIN;
CREATE ROLE m1s_lookup_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS;
CREATE ROLE m1s_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD ${q(pw.m1s_migrator)};
CREATE ROLE m1s_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT NOBYPASSRLS PASSWORD ${q(pw.m1s_app)};
GRANT ai_call_app TO m1s_app WITH INHERIT TRUE, SET TRUE;`);
  });
  step('database', () => {
    sql('postgres', 'postgres', `CREATE DATABASE ${DB} WITH OWNER = m1s_migrator TEMPLATE = template0 ENCODING = 'UTF8'`);
    sql('postgres', 'postgres', `REVOKE ALL ON DATABASE ${DB} FROM PUBLIC; GRANT CONNECT ON DATABASE ${DB} TO m1s_app`);
  });

  const MIG = join(DBDIR, 'migrations');
  const migs = readdirSync(MIG).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
  const hashes = Object.fromEntries(migs.map((f) => [f, sha(readFileSync(join(MIG, f)))]));
  const ev = { expected_database: DB };
  step('migrations 001-014 (m1s_migrator)', () => { for (const f of migs.filter((x) => /^0(0[1-9]|1[0-4])_/.test(x))) file('m1s_migrator', DB, `${MIG}/${f}`); return '14 files'; });
  step('migration 015 (m1s_migrator)', () => file('m1s_migrator', DB, `${MIG}/${migs.find((x) => x.startsWith('015_'))}`, ev));
  // 016 and 017 need an executor that can see every row of the tenant tables (documented: docs/DATABASE/uuid-migration-limitations-and-findings.md): the
  // staging instance's OWN administrator, on this new instance only.
  step('migrations 016 and 017 (staging instance administrator)', () => { for (const p of ['016_', '017_']) file('postgres', DB, `${MIG}/${migs.find((x) => x.startsWith(p))}`, ev); });

  step('reference rows: the four roles', () => {
    sql('postgres', DB, `INSERT INTO public.roles (role_code, role_name, description) VALUES ('SUPER_ADMIN', 'Super Admin', 'Platform administrator'), ('COMPANY_ADMIN', 'Company Admin / CEO', 'Organization administrator'), ('MANAGER', 'Manager / Team Leader', 'Team manager'), ('EMPLOYEE', 'Telecaller / Employee', 'Employee')`);
  });
  step('login lookup function ownership', () => {
    sql('postgres', DB, `GRANT USAGE ON SCHEMA public TO m1s_lookup_owner;
GRANT SELECT (user_id, organization_id, status, password_hash, email, role_id) ON public.users TO m1s_lookup_owner;
GRANT SELECT (role_id, role_code) ON public.roles TO m1s_lookup_owner;
GRANT SELECT (organization_id, status, organization_code) ON public.organizations TO m1s_lookup_owner;
GRANT SELECT (user_id, employee_code) ON public.employees TO m1s_lookup_owner;
GRANT CREATE ON SCHEMA public TO m1s_lookup_owner;
ALTER FUNCTION public.auth_find_login_accounts(text, text) OWNER TO m1s_lookup_owner;
REVOKE CREATE ON SCHEMA public FROM m1s_lookup_owner;`);
  });

  const m018 = migs.find((x) => x.startsWith('018_')); const m019 = migs.find((x) => x.startsWith('019_'));
  step('pre-check: 018 and 019 not applied yet', () => { if (sql('postgres', DB, "SELECT to_regprocedure('public.app_is_platform_identity()') IS NULL") !== 't') throw new Error('018 already applied; refusing to apply twice'); });
  step(`migration 018 (m1s_migrator) sha256 ${hashes[m018].slice(0, 12)}`, () => file('m1s_migrator', DB, `${MIG}/${m018}`));
  step('verify 018: identity helpers', () => {
    const r = sql('postgres', DB, `SELECT (SELECT bool_and(NOT prosecdef) FROM pg_proc WHERE proname IN ('app_is_platform_identity','app_is_tenant_identity') AND pronamespace = 'public'::regnamespace)::text || ',' ||
 has_function_privilege('ai_call_app', 'public.app_is_tenant_identity()', 'EXECUTE')::text || ',' || has_function_privilege('ai_call_platform', 'public.app_is_platform_identity()', 'EXECUTE')::text || ',' ||
 has_function_privilege('public', 'public.app_is_platform_identity()', 'EXECUTE')::text`);
    if (r !== 'true,true,true,false') throw new Error('unexpected helper privileges: ' + r);
    return 'SECURITY INVOKER, EXECUTE only for the two groups (PUBLIC revoked)';
  });
  step(`migration 019 (m1s_migrator) sha256 ${hashes[m019].slice(0, 12)}`, () => file('m1s_migrator', DB, `${MIG}/${m019}`));
  step('verify 019: least-privilege grants', () => {
    const r = sql('postgres', DB, `SELECT has_column_privilege('ai_call_platform','public.users','password_hash','SELECT')::text || ',' || has_column_privilege('ai_call_platform','public.users','phone','SELECT')::text || ',' ||
 has_column_privilege('ai_call_platform','public.users','status','UPDATE')::text || ',' || has_table_privilege('ai_call_platform','public.users','DELETE')::text || ',' || has_table_privilege('ai_call_platform','public.call_recordings','UPDATE')::text`);
    if (r !== 'false,false,true,false,false') throw new Error('unexpected platform grants: ' + r);
    return 'password_hash/phone unreadable, only status updatable on users, no delete, no recording write';
  });

  const m020 = migs.find((x) => x.startsWith('020_'));
  if (m020 !== undefined) {
    step(`migration 020 (m1s_migrator) sha256 ${hashes[m020].slice(0, 12)}`, () => file('m1s_migrator', DB, `${MIG}/${m020}`));
    step('verify 020: provisioning functions callable only by the platform group', () => {
      const f = 'public.platform_create_organization(text,text,text,text,text,text)';
      const r = sql('postgres', DB, `SELECT has_function_privilege('ai_call_platform', '${f}', 'EXECUTE')::text || ',' || has_function_privilege('ai_call_app', '${f}', 'EXECUTE')::text || ',' || has_function_privilege('public', '${f}', 'EXECUTE')::text || ',' || has_table_privilege('ai_call_platform', 'public.organizations', 'INSERT')::text`);
      if (r !== 'true,false,false,false') throw new Error('unexpected 020 privileges: ' + r);
      return 'EXECUTE only for ai_call_platform; the platform group still has no INSERT on organizations';
    });
  }

  step('D8 platform login (staging instance administrator)', () => {
    const validUntil = new Date(Date.now() + 90 * 86400000).toISOString();
    file('postgres', DB, join(DBDIR, 'provisioning', 'D8_platform_login.sql'), { platform_login: 'm1s_platform', target_database: DB, valid_until: validUntil }, false);
    writeFileSync(`${SEC}/_pw.sql`, `ALTER ROLE m1s_platform PASSWORD ${q(pw.m1s_platform)};\n`);
    file('postgres', DB, `${SEC}/_pw.sql`, {}, false); rmSync(`${SEC}/_pw.sql`, { force: true });
    return `valid until ${validUntil.slice(0, 10)}`;
  });
  step('D8 verification P01-P13 and Z99', () => {
    const r = psql('postgres', DB, ['--csv', '-v', 'platform_login=m1s_platform', '-f', join(DBDIR, 'provisioning', 'D8_platform_login_verify.sql')]);
    const rows = r.out.split(/\r?\n/).filter((l) => /^P\d\d,|^Z99,/.test(l));
    if (r.status !== 0 || rows.length !== 14 || !rows.every((l) => /,PASS$/.test(l))) throw new Error('D8 verification did not pass: ' + rows.filter((l) => !/,PASS$/.test(l)).join(' | '));
    return '14 of 14 PASS';
  });

  // ---- initial identities: hashed by the application's own function; passwords only in the protected secrets folder -------------
  const envLines = {
    NODE_ENV: 'development', PORT: String(API_PORT), CORS_ORIGIN: `http://localhost:${WEB_PORT}`, DB_HOST: '127.0.0.1', DB_PORT: String(PG_PORT), DB_NAME: DB,
    DB_APP_USER: 'm1s_app', DB_APP_PASSWORD: pw.m1s_app, DB_PLATFORM_USER: 'm1s_platform', DB_PLATFORM_PASSWORD: pw.m1s_platform,
    JWT_SECRET: jwt.tenant, PLATFORM_JWT_SECRET: jwt.platform, PLATFORM_RATE_LIMIT_HMAC_SECRET: jwt.hmac, JWT_ACCESS_EXPIRES_IN: '15m', JWT_REFRESH_EXPIRES_IN: '7d',
    S3_BUCKET: 'staging-unused-bucket', S3_ENDPOINT: '', S3_ACCESS_KEY: '', S3_SECRET_KEY: '', REDIS_HOST: '127.0.0.1', REDIS_PORT: String(REDIS_PORT), REDIS_PASSWORD: '',
  };
  step('initial Super Admin and demo tenant admin', () => {
    const TSX = join(BACKEND, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const hs = `${SEC}/_hash.mts`; const out = `${SEC}/_hashes.json`;
    writeFileSync(hs, `import { writeFileSync } from 'node:fs';\nimport { hashPassword } from 'file:///${join(BACKEND, 'src', 'modules', 'auth', 'password.service.ts').split('\\').join('/')}';\nwriteFileSync(process.env['OUT'] ?? '', JSON.stringify({ s: await hashPassword(process.env['P_SUPER'] ?? ''), t: await hashPassword(process.env['P_TENANT'] ?? '') }));\n`);
    const r = run(process.execPath, [TSX, hs], { cwd: BACKEND, env: { ...envLines, OUT: out, P_SUPER: pw.super, P_TENANT: pw.tenant } });
    rmSync(hs, { force: true });
    if (r.status !== 0) throw new Error('hashing failed');
    const h = JSON.parse(readFileSync(out, 'utf8')); rmSync(out, { force: true });
    const role = (c) => `(SELECT role_id FROM public.roles WHERE role_code = '${c}')`;
    sql('postgres', DB, `INSERT INTO public.organizations (organization_id, company_name, organization_code, status) VALUES ('stg_demo', 'Staging Demo Company', ${q(TENANT_ORG_CODE)}, 'active');
INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status) VALUES
 (NULL, ${role('SUPER_ADMIN')}, 'Staging Super Admin', ${q(SUPER_EMAIL)}, ${q(h.s)}, 'active'),
 ('stg_demo', ${role('COMPANY_ADMIN')}, 'Staging Demo Admin', ${q(TENANT_EMAIL)}, ${q(h.t)}, 'active');`);
    return 'one Super Admin, one demo organization with one company admin';
  });

  step('Redis container', () => {
    const r = run('docker', ['run', '-d', '--name', REDIS_C, '--label', 'aicall-staging=1', '-p', `127.0.0.1:${REDIS_PORT}:6379`, 'redis:7.4-alpine', 'redis-server', '--save', '', '--appendonly', 'no']);
    if (r.status !== 0) throw new Error('redis container failed: ' + r.err.slice(0, 200));
    sleep(2500);
  });

  step('secrets written (protected folder, not printed)', () => {
    writeFileSync(`${SEC}/staging.env`, Object.entries(envLines).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
    writeFileSync(`${SEC}/credentials.txt`, [
      '# STAGING ONLY (local, non-production). Keep this file private; it is outside the repository.', `API: http://localhost:${API_PORT}   Web: http://localhost:${WEB_PORT}`, '',
      'SUPER ADMIN (leave the organization code EMPTY on the login page)', `  login: ${SUPER_EMAIL}`, `  password: ${pw.super}`, '',
      'DEMO TENANT ADMIN (for the "tenant cannot reach platform pages" tests)', `  organization code: ${TENANT_ORG_CODE}`, `  login: ${TENANT_EMAIL}`, `  password: ${pw.tenant}`, '',
      'Change both passwords before any real use. The database passwords are in staging.env.', ''].join('\n'));
    for (const f of ['pg_admin_pw.txt']) { /* kept: the container reads it at start and the administrator password may be needed to restart */ void f; }
    return 'staging.env, credentials.txt, pgpass.conf';
  });

  rmSync(STATE, { force: true });
  const dir = writeEvidence(true);
  writeFileSync(join(dir, 'migration-hashes.json'), JSON.stringify(hashes, null, 1));
  console.log(`\nStaging stack is ready. Evidence: ${dir}\nNext: node database/staging/staging-ctl.mjs start   then   node database/staging/verify-staging.mjs`);
}
main().catch((e) => { console.error('SETUP ABORTED:', e.message); process.exitCode = 2; });
