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
import { Harness, sha256, validateManifest } from '../uuid_rehearsal/harness/lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const DBDIR = join(ROOT, 'database');
const PORT = 56434;
const IMAGE = 'postgres:18';
const runId = process.argv[2] ?? 'g' + new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const WORK = `C:/ai-call-verify/${runId}`;
const WORK_WIN = WORK.replace(/\//g, '\\');
const CNAME = `aicall-g2proof-${runId}`;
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

const privSql = (role) => `SELECT json_build_object(
 'tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p')),
 'select_missing', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT has_table_privilege('${role}', c.oid, 'SELECT')),
 'table_write_granted', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f') AND (has_table_privilege('${role}', c.oid, 'INSERT') OR has_table_privilege('${role}', c.oid, 'UPDATE') OR has_table_privilege('${role}', c.oid, 'DELETE') OR has_table_privilege('${role}', c.oid, 'TRUNCATE') OR has_table_privilege('${role}', c.oid, 'REFERENCES') OR has_table_privilege('${role}', c.oid, 'TRIGGER'))),
 'column_write_granted', (SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND a.attnum > 0 AND NOT a.attisdropped AND (has_column_privilege('${role}', c.oid, a.attnum, 'INSERT') OR has_column_privilege('${role}', c.oid, a.attnum, 'UPDATE'))),
 'sequences', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S'),
 'sequence_select_missing', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S' AND NOT (CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('${role}', c.oid, 'SELECT') END)),
 'sequence_write_granted', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S' AND (CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('${role}', c.oid, 'UPDATE') OR has_sequence_privilege('${role}', c.oid, 'USAGE') END)),
 'schema_usage', has_schema_privilege('${role}', 'public', 'USAGE'),
 'schema_create', has_schema_privilege('${role}', 'public', 'CREATE'),
 'other_schema_create', (SELECT count(*) FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' AND has_schema_privilege('${role}', oid, 'CREATE')),
 'db_connect', has_database_privilege('${role}', current_database(), 'CONNECT'),
 'db_create', has_database_privilege('${role}', current_database(), 'CREATE'),
 'db_temp', has_database_privilege('${role}', current_database(), 'TEMPORARY'),
 'other_db_connect', (SELECT count(*) FROM pg_database WHERE datname <> current_database() AND has_database_privilege('${role}', oid, 'CONNECT')),
 'other_db_connect_public', (SELECT count(*) FROM pg_database d WHERE d.datname <> current_database() AND EXISTS (SELECT 1 FROM aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a WHERE a.grantee = 0 AND a.privilege_type = 'CONNECT')),
 'other_db_connect_direct', (SELECT count(*) FROM pg_database d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a WHERE d.datname <> current_database() AND a.grantee = r.oid AND a.privilege_type = 'CONNECT'),
 'owned_objects', (SELECT count(*) FROM pg_class WHERE relowner = r.oid) + (SELECT count(*) FROM pg_proc WHERE proowner = r.oid) + (SELECT count(*) FROM pg_namespace WHERE nspowner = r.oid) + (SELECT count(*) FROM pg_database WHERE datdba = r.oid),
 'memberships', (SELECT count(*) FROM pg_auth_members WHERE member = r.oid),
 'members', (SELECT count(*) FROM pg_auth_members WHERE roleid = r.oid),
 'super', r.rolsuper, 'createdb', r.rolcreatedb, 'createrole', r.rolcreaterole, 'replication', r.rolreplication, 'bypassrls', r.rolbypassrls, 'login', r.rolcanlogin,
 'connlimit', r.rolconnlimit, 'valid_until_future', (r.rolvaliduntil IS NOT NULL AND r.rolvaliduntil > now() AND r.rolvaliduntil < now() + interval '5 hours')
)::text FROM pg_roles r WHERE r.rolname = '${role}'`;
const privExpected = (role, tables, seqs) => ({
  tables, select_missing: 0, table_write_granted: 0, column_write_granted: 0, sequences: seqs, sequence_select_missing: 0, sequence_write_granted: 0,
  schema_usage: true, schema_create: false, other_schema_create: 0, db_connect: true, db_create: false, db_temp: false, other_db_connect_direct: 0,
  owned_objects: 0, memberships: 0, members: 0, super: false, createdb: false, createrole: false, replication: false, bypassrls: role === ROLE_DA, login: true,
  connlimit: 1, valid_until_future: true,
});

function buildPlan() {
  ['psql_version', 'pg_dump_version', 'docker_version', 'image_digest', 'hashes', 'volumes_before', 'docker_run', 'sentinel', 'target_check', 'server_version'].forEach((s) => D(`ENV.${s}`));
  ['roles', 'createdb', ...Array.from({ length: 14 }, (_, i) => `mig${String(i + 1).padStart(3, '0')}`), 'seed', 'mig015', 'mig016', 'mig017', 'rename', 'tables', 'acl_before', 'snapshot_before'].forEach((s) => D(`BASE.${s}`));
  ['create_roles', 'grants', 'password_note'].forEach((s) => D(`G2.${s}`));
  for (const r of ROLES) { D(`PRIV.${r}.matrix`); D(`PRIV.${r}.matrix.verdict`); D(`PRIV.${r}.login_identity`); D(`PRIV.${r}.login_identity.verdict`); D(`PRIV.${r}.rls_active`); D(`PRIV.${r}.rls_active.verdict`); }
  for (const r of ROLES) for (const [n] of DENIALS) D(`NEG.${r}.${n}`, 1, DENIED);
  D('NEG.expired_credential', 2, 'password authentication failed');
  D('INT.after_denials'); D('INT.after_denials.verdict');
  // dumps
  D('DUMP.schema_only.a'); D('DUMP.schema_only.b'); D('DUMP.schema_only.toc.a'); D('DUMP.schema_only.toc.b'); D('DUMP.schema_only.toc.verdict');
  D('DUMP.schema_only.toc_data_free');
  D('DUMP.schema_only.createdb'); D('DUMP.data.createdb'); D('DUMP.schema_only.restore'); D('DUMP.schema_only.restore.check'); D('DUMP.schema_only.restore.verdict');
  D('DUMP.data_by_schema_role_refused', 1, 'row-level security');
  D('DUMP.data.dump'); D('DUMP.data.toc'); D('DUMP.data.toc.verdict');
  ['pre-data', 'data', 'post-data'].forEach((s) => D(`DUMP.data.restore.${s}`));
  D('DUMP.data.restore.snapshot'); D('DUMP.data.restore.verdict');
  D('DUMP.data.role_sees_rows'); D('DUMP.data.role_sees_rows.verdict');
  D('DUMP.sha256');
  D('CLEAN.drop_roles'); D('CLEAN.roles_gone'); D('CLEAN.roles_gone.verdict'); D('CLEAN.acl_after'); D('CLEAN.acl_restored');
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
  const names = ['postgres', 'm1s_migrator', 'm1s_app', ROLE_SO, ROLE_DA, ROLE_EX];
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

  // ---- G2: the exact statements of the authorization request (administrator of the disposable instance) --------------------------
  const until = new Date(Date.now() + 4 * 3600 * 1000).toISOString();
  const create = `CREATE ROLE ${ROLE_SO} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1 VALID UNTIL ${q(until)} PASSWORD ${q(pw[ROLE_SO])};
CREATE ROLE ${ROLE_DA} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS CONNECTION LIMIT 1 VALID UNTIL ${q(until)} PASSWORD ${q(pw[ROLE_DA])};
CREATE ROLE ${ROLE_EX} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION VALID UNTIL '2020-01-01 00:00:00+00' PASSWORD ${q(pw[ROLE_EX])};
GRANT CONNECT ON DATABASE ${SRC} TO ${ROLE_EX};
`;
  const cr = `${WORK}/_create.sql`; writeFileSync(cr, create);
  h.psql({ id: 'G2.create_roles', user: 'postgres', db: SRC, file: cr, csv: false }); rmSync(cr, { force: true });
  const grants = ROLES.map((r) => `GRANT CONNECT ON DATABASE ${SRC} TO ${r}; GRANT USAGE ON SCHEMA public TO ${r}; GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${r}; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${r};`).join('\n');
  h.psql({ id: 'G2.grants', user: 'postgres', db: SRC, csv: false, sql: grants });
  h.internal('G2.password_note', true, { note: 'passwords were generated by the harness and exist only in pgpass.conf (deleted at the end); the real identity would use an interactive \\password' });

  // ---- effective privileges, as the administrator inspecting the role and as the role itself ---------------------------------------
  for (const r of ROLES) {
    const m = h.psql({ id: `PRIV.${r}.matrix`, user: 'postgres', db: SRC, csv: false, tuplesOnly: true, sql: privSql(r) });
    let act = {}; try { act = JSON.parse(m.out.trim()); } catch { /* verdict fails */ }
    const bad = diffKeys(act, privExpected(r, TABLES.length, SEQS));
    // CONNECT on other databases can only come from PUBLIC (default), never from a direct grant: every reachable database must be a PUBLIC-connectable one
    if (act.other_db_connect !== act.other_db_connect_public) bad.push(`other_db_connect ${act.other_db_connect} != via PUBLIC ${act.other_db_connect_public}`);
    h.internal(`PRIV.${r}.matrix.verdict`, bad.length === 0, { checked: Object.keys(privExpected(r, 0, 0)).length, mismatches: bad }, bad.join('; '));
    const who = h.psql({ id: `PRIV.${r}.login_identity`, user: r, db: SRC, csv: false, tuplesOnly: true, sql: `SELECT current_user || ',' || session_user || ',' || (SELECT rolsuper::text FROM pg_roles WHERE rolname = current_user) || ',' || (SELECT rolbypassrls::text FROM pg_roles WHERE rolname = current_user)` });
    const wantW = `${r},${r},false,${r === ROLE_DA}`;
    h.internal(`PRIV.${r}.login_identity.verdict`, who.out.trim() === wantW, { got: who.out.trim(), want: wantW }, who.out.trim() === wantW ? '' : 'login identity mismatch');
    const rls = h.psql({ id: `PRIV.${r}.rls_active`, user: r, db: SRC, csv: false, tuplesOnly: true, sql: `SELECT string_agg(t || '=' || row_security_active(('public.' || t)::regclass)::text, ',' ORDER BY t) FROM unnest(ARRAY['employees','call_recordings','organizations','users','departments']) t` });
    const want = ['call_recordings', 'departments', 'employees', 'organizations', 'users'].map((t) => `${t}=${r === ROLE_SO}`).join(',');
    h.internal(`PRIV.${r}.rls_active.verdict`, rls.out.trim() === want, { got: rls.out.trim(), want }, rls.out.trim() === want ? '' : 'row_security_active mismatch');
  }

  // ---- every write / DDL attempt must be refused (each is its own stage; counts are compared afterwards) ---------------------------
  for (const r of ROLES) for (const [n, sql] of DENIALS) h.psql({ id: `NEG.${r}.${n}`, user: r, db: SRC, csv: false, expectedExit: 1, stderrMustMatch: [DENIED], sql });
  h.psql({ id: 'NEG.expired_credential', user: ROLE_EX, db: SRC, csv: false, expectedExit: 2, stderrMustMatch: ['password authentication failed'], sql: 'SELECT 1' });
  const after = h.psql({ id: 'INT.after_denials', user: 'postgres', db: SRC, sql: snapSql });
  const snap1 = parseSnap(after.out);
  h.internal('INT.after_denials.verdict', sameJson(SNAP0, snap1), { tables: TABLES.length, changed: Object.keys(SNAP0).filter((t) => SNAP0[t] !== snap1[t]) }, 'data changed after the denial tests');

  // ---- schema-only dump WITHOUT BYPASSRLS --------------------------------------------------------------------------------------
  const dump = (id, role, file, extra = [], expectedExit = 0, stderrMustMatch = []) => h.stage({ id, exe: 'pg_dump', args: ['-w', '-h', '127.0.0.1', '-p', String(PORT), '-U', role, '-d', SRC, '-Fc', '--no-owner', '--no-acl', '--lock-wait-timeout=10s', ...extra, '-f', file], expectedExit, stderrMustMatch, db: SRC, user: role });
  const F = (n) => `${WORK}/dumps/${n}.dump`;
  dump('DUMP.schema_only.a', ROLE_SO, F('schema_a'), ['--schema-only']);
  dump('DUMP.schema_only.b', ROLE_SO, F('schema_b'), ['--schema-only']);
  const toc = (id, file) => h.stage({ id, exe: 'pg_restore', args: ['--list', file] });
  const ta = toc('DUMP.schema_only.toc.a', F('schema_a')); const tb = toc('DUMP.schema_only.toc.b', F('schema_b'));
  const norm = (t) => t.split(/\r?\n/).filter((l) => l && !l.startsWith(';')).join('\n');
  h.internal('DUMP.schema_only.toc.verdict', ta.ok && tb.ok && norm(ta.out) === norm(tb.out) && norm(ta.out).length > 1000, { toc_sha256: sha256(norm(ta.out)), lines: norm(ta.out).split('\n').length }, 'two schema-only dumps differ');
  h.internal('DUMP.schema_only.toc_data_free', !/TABLE DATA/.test(ta.out), { table_data_entries: (ta.out.match(/TABLE DATA/g) ?? []).length }, 'schema-only dump contains TABLE DATA');
  const restore = (id, db, file, section = null) => h.stage({ id, exe: 'pg_restore', args: ['-w', '-h', '127.0.0.1', '-p', String(PORT), '-U', 'postgres', '-d', db, '--no-owner', '--no-acl', '--exit-on-error', ...(section ? [`--section=${section}`] : []), file], db, user: 'postgres' });
  h.psql({ id: 'DUMP.schema_only.createdb', user: 'postgres', db: 'postgres', csv: false, sql: 'CREATE DATABASE clone_g2s' });
  restore('DUMP.schema_only.restore', 'clone_g2s', F('schema_a'));
  const sChk = h.psql({ id: 'DUMP.schema_only.restore.check', user: 'postgres', db: 'clone_g2s', sql: snapSql });
  const sSnap = parseSnap(sChk.out);
  h.internal('DUMP.schema_only.restore.verdict', Object.keys(sSnap).length === TABLES.length && Object.values(sSnap).every((v) => v.startsWith('0:')), { tables: Object.keys(sSnap).length, expected_tables: TABLES.length, rows_total: 0 }, 'schema-only restore: wrong table count or rows present');

  // ---- a data dump with the NON-bypass identity must be REFUSED (never silently partial) ----------------------------------------
  dump('DUMP.data_by_schema_role_refused', ROLE_SO, F('refused'), [], 1, ['row-level security']);

  // ---- schema + data dump with the BYPASSRLS identity, exactly the options of the procedure -------------------------------------
  dump('DUMP.data.dump', ROLE_DA, F('data'), EXCLUDED.map((t) => `--exclude-table-data=public.${t}`));
  const td = toc('DUMP.data.toc', F('data'));
  const dataEntries = [...td.out.matchAll(/TABLE DATA public (\S+)/g)].map((m) => m[1]).sort();
  const okToc = td.ok && JSON.stringify(dataEntries) === JSON.stringify([...INCLUDED].sort()) && !EXCLUDED.some((t) => dataEntries.includes(t));
  h.internal('DUMP.data.toc.verdict', okToc, { table_data_entries: dataEntries.length, expected: INCLUDED.length, excluded_present: EXCLUDED.filter((t) => dataEntries.includes(t)) }, 'TABLE DATA entries differ from the expected set');
  h.psql({ id: 'DUMP.data.createdb', user: 'postgres', db: 'postgres', csv: false, sql: 'CREATE DATABASE clone_g2' });
  for (const sec of ['pre-data', 'data', 'post-data']) restore(`DUMP.data.restore.${sec}`, 'clone_g2', F('data'), sec);
  const cs = h.psql({ id: 'DUMP.data.restore.snapshot', user: 'postgres', db: 'clone_g2', sql: snapSql });
  const cSnap = parseSnap(cs.out);
  const wrong = [...INCLUDED.filter((t) => cSnap[t] !== SNAP0[t]), ...EXCLUDED.filter((t) => !String(cSnap[t]).startsWith('0:'))];
  h.internal('DUMP.data.restore.verdict', wrong.length === 0, { tables_compared: INCLUDED.length, excluded_empty: EXCLUDED.length, mismatches: wrong }, `restored data differs: ${wrong.join(',')}`);
  const emp = h.psql({ id: 'DUMP.data.role_sees_rows', user: ROLE_DA, db: SRC, csv: false, tuplesOnly: true, sql: 'SELECT count(*) FROM public.employees' });
  const wantEmp = SNAP0.employees.split(':')[0];
  h.internal('DUMP.data.role_sees_rows.verdict', emp.out.trim() === wantEmp && Number(wantEmp) > 0, { employees_seen: emp.out.trim(), employees_actual: wantEmp }, 'the data identity does not see every employee row');
  const dumpHashes = Object.fromEntries(readdirSync(`${WORK}/dumps`).map((f) => [f, { sha256: sha256(readFileSync(`${WORK}/dumps/${f}`)), bytes: statSync(`${WORK}/dumps/${f}`).size }]));
  h.internal('DUMP.sha256', ['schema_a.dump', 'schema_b.dump', 'data.dump'].every((f) => dumpHashes[f]?.bytes > 0), dumpHashes, 'an expected dump file is missing or empty');

  // ---- cleanup: the identities leave nothing behind ----------------------------------------------------------------------------
  h.psql({ id: 'CLEAN.drop_roles', user: 'postgres', db: SRC, csv: false, sql: `DROP OWNED BY ${ROLE_SO}, ${ROLE_DA}, ${ROLE_EX}; DROP ROLE ${ROLE_SO}, ${ROLE_DA}, ${ROLE_EX}` });
  const gone = h.psql({ id: 'CLEAN.roles_gone', user: 'postgres', db: SRC, csv: false, tuplesOnly: true, sql: "SELECT (SELECT count(*) FROM pg_roles WHERE rolname LIKE 'g2\\_dump\\_%')::text || ',' || (SELECT count(*) FROM pg_shdepend d JOIN pg_database db ON db.oid = d.dbid WHERE d.refclassid = 'pg_authid'::regclass AND NOT EXISTS (SELECT 1 FROM pg_authid a WHERE a.oid = d.refobjid))::text" });
  h.internal('CLEAN.roles_gone.verdict', gone.out.trim() === '0,0', { got: gone.out.trim() }, 'a dump role or a dangling dependency remains');
  const aclAfter = h.psql({ id: 'CLEAN.acl_after', user: 'postgres', db: SRC, csv: false, tuplesOnly: true, sql: aclSql }).out.trim();
  h.internal('CLEAN.acl_restored', aclAfter === aclBefore, { before_sha256: sha256(aclBefore), after_sha256: sha256(aclAfter) }, 'object ACLs differ from the state before the identities existed');

  const lab = run('docker', ['inspect', CNAME, '--format', '{{index .Config.Labels "aicall-verify"}}']).stdout.toString().trim();
  if (lab !== runId) throw new Error('refusing to remove a container without this run label');
  h.docker('END.docker_rm', ['rm', '-f', '-v', CNAME]);
  const volsAfter = run('docker', ['volume', 'ls', '-q']).stdout.toString().split(/\r?\n/).filter(Boolean).sort();
  h.internal('END.volumes_after', JSON.stringify(volsAfter) === JSON.stringify(volsBefore), { before: volsBefore.length, after: volsAfter.length });
  h.internal('END.container_gone', run('docker', ['inspect', CNAME]).status !== 0 && !(await portOpen()), {});

  const verdict = validateManifest({ plan: JSON.parse(readFileSync(h.planPath, 'utf8')), manifestPath: h.manifestPath, comparePath: null, stageDir: h.stageDir, expectedPort: PORT });
  const rows = readFileSync(h.manifestPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const bad = rows.filter((r) => !r.ok).map((r) => `${r.stage_id}: ${r.why}`);
  writeFileSync(`${WORK}/summary.json`, JSON.stringify({ runId, validator_ok: verdict.ok, validator_errors: verdict.errors, stages: verdict.stages, failed_stages: bad, plan_sha256: h.planSha256, manifest_sha256: sha256(readFileSync(h.manifestPath)), image: dig.out.trim(), tables: TABLES.length, included: INCLUDED.length, dump_files: dumpHashes }, null, 1));
  rmSync(`${WORK}/dumps`, { recursive: true, force: true });   // dumps hold (synthetic) rows: only their hashes are kept as evidence
  for (const f of ['pw.txt', 'pgpass.conf', '_createdb.sql']) rmSync(`${WORK}/${f}`, { force: true });
  const dest = join(ROOT, 'evidence', 'g2_dump_identity', runId); mkdirSync(dirname(dest), { recursive: true }); cpSync(WORK, dest, { recursive: true });
  console.log(JSON.stringify({ runId, validator_ok: verdict.ok, errors: verdict.errors.slice(0, 8), failed_stages: bad.slice(0, 15), stages: verdict.stages, evidence: dest }));
}
main().catch((e) => { console.error('HARNESS ABORTED:', e.message); process.exitCode = 2; });
