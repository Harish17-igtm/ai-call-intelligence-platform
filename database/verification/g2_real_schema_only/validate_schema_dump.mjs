#!/usr/bin/env node
// validate_schema_dump.mjs - OFFLINE validation of a schema-only dump handed over by the database owner. It never connects to any source:
// it reads the dump FILE, restores it into a NEW disposable container (label + sentinel verified, loopback port, container removed at the end)
// and compares the restored catalog with the reference table of contents of the rehearsal baseline.
//   node validate_schema_dump.mjs --dump <file> --sha256 <hash reported by the operator> [--preflight <preflight_output.csv>] [--account <name>] [--operator <name or role>] [--database ai_call_m1_scratch]
// Needs: Docker, PostgreSQL 18 client tools (pg_restore, psql) on PATH. No password, no connection string is read or printed.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Harness, sha256, validateManifest } from '../uuid_rehearsal/harness/lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const DUMP = arg('dump'); const WANT_SHA = (arg('sha256') ?? '').toLowerCase(); const PREFLIGHT = arg('preflight'); const EXPECT_DB = arg('database') ?? 'ai_call_m1_scratch';
if (!DUMP || !/^[0-9a-f]{64}$/.test(WANT_SHA)) { console.error('usage: --dump <file> --sha256 <64 hex> [--preflight <csv>] [--database <name>]'); process.exit(2); }
const ACCOUNT = arg('account') ?? 'NOT STATED'; const OPERATOR = arg('operator') ?? 'NOT STATED';   // identity of the dump taker, as stated by the operator (never a password)
const PORT = 56436; const IMAGE = 'postgres:18';
const runId = arg('run-id') ?? 's' + new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const WORK = `C:/ai-call-verify/${runId}`; const WORK_WIN = WORK.replace(/\//g, '\\'); const CNAME = `aicall-g2schema-${runId}`;
mkdirSync(WORK, { recursive: true });
const h = new Harness({ runId, workDir: WORK, port: PORT, container: CNAME, label: runId, image: IMAGE });
const D = (id, e = 0, p = null) => h.declare(id, e, p);
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const portOpen = () => new Promise((res) => { const s = net.connect(PORT, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
const run = (exe, args) => spawnSync(exe, args, { env: h.env });
const CLONE = 'clone_g2s'; let VOLS_BEFORE = null;

['pg_restore_version', 'psql_version', 'docker_version', 'image_digest', 'hashes', 'volumes_before', 'docker_run', 'sentinel', 'target_check'].forEach((s) => D(`ENV.${s}`));
['file', 'sha256', 'magic', 'preflight'].forEach((s) => D(`IN.${s}`)); D('IN.toc'); D('IN.toc.verdict');
['roles', 'createdb', 'restore', 'counts', 'counts.verdict', 'rows', 'rows.verdict'].forEach((s) => D(`RESTORE.${s}`));
D('COMPARE.reference'); D('END.docker_rm'); D('END.volumes_after'); D('END.container_gone');
h.freezePlan();

const normalize = (toc) => toc.split(/\r?\n/).filter((l) => l && !l.startsWith(';')).map((l) => l.replace(/^\d+; \d+ \d+ /, '')).sort();
const countTypes = (lines) => { const c = {}; for (const l of lines) { const m = /^([A-Z][A-Z ]*?) (public|-) /.exec(l); const t = m ? m[1] : 'OTHER'; c[t] = (c[t] ?? 0) + 1; } return c; };

async function main() {
  if (await portOpen()) throw new Error(`port ${PORT} already in use`);
  const pw = randomBytes(18).toString('base64url');
  writeFileSync(`${WORK}/pw.txt`, pw); writeFileSync(`${WORK}/pgpass.conf`, `127.0.0.1:${PORT}:*:postgres:${pw}\n`);
  h.stage({ id: 'ENV.pg_restore_version', exe: 'pg_restore', args: ['--version'] });
  h.stage({ id: 'ENV.psql_version', exe: 'psql', args: ['--version'] });
  h.stage({ id: 'ENV.docker_version', exe: 'docker', args: ['version', '--format', '{{.Server.Version}}'] });
  const dig = h.stage({ id: 'ENV.image_digest', exe: 'docker', args: ['image', 'inspect', IMAGE, '--format', '{{index .RepoDigests 0}}'] });
  const refPath = join(HERE, 'reference_schema_only_toc.txt');
  h.internal('ENV.hashes', true, { plan_sha256: h.planSha256, image: dig.out.trim(), operator_stated: { account: ACCOUNT, operator: OPERATOR, note: 'stated by the operator; the validator cannot verify it' }, validator_sha256: sha256(readFileSync(fileURLToPath(import.meta.url))), reference_toc_sha256: sha256(readFileSync(refPath)), preflight_sql_sha256: sha256(readFileSync(join(HERE, 'preflight_privileges.sql'))) });

  // ---- the file itself -------------------------------------------------------------------------------------------------------
  const present = existsSync(DUMP) && statSync(DUMP).isFile();
  h.internal('IN.file', present, { bytes: present ? statSync(DUMP).size : 0 }, 'dump file not found');
  if (!present) return finish(false);
  const bytes = readFileSync(DUMP); const got = sha256(bytes);
  const shaOk = got === WANT_SHA;
  h.internal('IN.sha256', shaOk, { sha256: got, operator_reported: WANT_SHA }, 'SHA-256 differs from the value the operator reported (file changed or damaged in transfer)');
  const magicOk = bytes.subarray(0, 5).toString('latin1') === 'PGDMP';
  h.internal('IN.magic', magicOk, { magic: bytes.subarray(0, 5).toString('latin1') }, 'not a pg_dump custom-format archive');
  let pre = { ok: true, note: 'not supplied (the account privileges are then NOT evidenced)' };
  if (PREFLIGHT) { const t = readFileSync(PREFLIGHT, 'utf8'); const z = /^Z99,[^\r\n]*,PASS,/m.test(t) || /(^|\n)Z99,.*,PASS,/.test(t); pre = { ok: z, note: z ? 'Z99 PASS' : 'Z99 not PASS', sha256: sha256(t) }; }
  h.internal('IN.preflight', pre.ok, pre, 'the pre-dump privilege check did not pass');

  const toc = h.stage({ id: 'IN.toc', exe: 'pg_restore', args: ['--list', DUMP] });
  const header = (k) => new RegExp(`^;\\s+${k}:\\s*(.+)$`, 'm').exec(toc.out)?.[1]?.trim() ?? '';
  const lines = normalize(toc.out); const types = countTypes(lines);
  const tocOk = toc.ok && header('dbname') === EXPECT_DB && /^18\./.test(header('Dumped from database version')) && !/TABLE DATA/.test(toc.out) && lines.length > 100;
  h.internal('IN.toc.verdict', tocOk, { dbname: header('dbname'), dumped_from: header('Dumped from database version'), dumped_by: header('Dumped by pg_dump version'), format: header('Format'), table_data_entries: (toc.out.match(/TABLE DATA/g) ?? []).length, entries: lines.length, by_type: types }, 'the archive is not a PostgreSQL 18 schema-only dump of the expected database');
  if (!shaOk || !magicOk || !tocOk || !pre.ok) return finish(false);   // nothing is restored from a file that failed an input check

  // ---- disposable restore -------------------------------------------------------------------------------------------------------
  const volsBefore = run('docker', ['volume', 'ls', '-q']).stdout.toString().split(/\r?\n/).filter(Boolean).sort();
  VOLS_BEFORE = volsBefore;
  h.internal('ENV.volumes_before', true, { count: volsBefore.length });
  h.docker('ENV.docker_run', ['run', '-d', '--name', CNAME, '--label', `aicall-verify=${runId}`, '-e', 'POSTGRES_PASSWORD_FILE=/run/secrets/pg_pw',
    '--mount', `type=bind,source=${WORK_WIN}\\pw.txt,target=/run/secrets/pg_pw,readonly`, '--tmpfs', '/var/lib/postgresql:rw,size=1g', '-p', `127.0.0.1:${PORT}:5432`, IMAGE]);
  let ready = false; for (let i = 0; i < 40 && !ready; i++) { sleepMs(1500); ready = run('pg_isready', ['-h', '127.0.0.1', '-p', String(PORT), '-U', 'postgres']).status === 0; }
  if (!ready) throw new Error('instance not ready'); sleepMs(2000);
  h.psql({ id: 'ENV.sentinel', user: 'postgres', db: 'postgres', csv: false, sql: 'CREATE DATABASE rehearsal_sentinel' });
  h.internal('ENV.target_check', h.assertTarget(), { sentinel: true });
  // roles named in policies and GRANTs must exist for a plain restore; --no-acl --no-owner makes that unnecessary, policies need the two groups
  h.psql({ id: 'RESTORE.roles', user: 'postgres', db: 'postgres', csv: false, sql: 'CREATE ROLE ai_call_app NOLOGIN; CREATE ROLE ai_call_platform NOLOGIN; CREATE ROLE m1s_lookup_owner NOLOGIN' });
  h.psql({ id: 'RESTORE.createdb', user: 'postgres', db: 'postgres', csv: false, sql: `CREATE DATABASE ${CLONE}` });
  h.stage({ id: 'RESTORE.restore', exe: 'pg_restore', args: ['-w', '-h', '127.0.0.1', '-p', String(PORT), '-U', 'postgres', '-d', CLONE, '--no-owner', '--no-acl', '--exit-on-error', DUMP], db: CLONE, user: 'postgres' });
  const cnt = h.psql({ id: 'RESTORE.counts', user: 'postgres', db: CLONE, csv: false, tuplesOnly: true,
    sql: `SELECT json_build_object('tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p')), 'sequences', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S'), 'functions', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'), 'triggers', (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal), 'policies', (SELECT count(*) FROM pg_policy), 'constraints', (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public'), 'indexes', (SELECT count(*) FROM pg_indexes WHERE schemaname = 'public'), 'rls_enabled', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity), 'rls_forced', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relforcerowsecurity))::text` });
  let counts = {}; try { counts = JSON.parse(cnt.out.trim()); } catch { /* verdict fails */ }
  const expTables = (types.TABLE ?? 0); const expSeq = (types.SEQUENCE ?? 0); const expTrig = (types.TRIGGER ?? 0); const expPol = (types.POLICY ?? 0);
  const okCounts = counts.tables === expTables && counts.sequences === expSeq && counts.triggers === expTrig && counts.policies === expPol;
  h.internal('RESTORE.counts.verdict', okCounts, { restored: counts, from_archive_toc: { tables: expTables, sequences: expSeq, triggers: expTrig, policies: expPol } }, 'restored object counts differ from the archive contents');
  const rows = h.psql({ id: 'RESTORE.rows', user: 'postgres', db: CLONE, csv: false, tuplesOnly: true, sql: `SELECT coalesce(sum((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', schemaname, tablename), false, true, '')))[1]::text::bigint), 0) FROM pg_tables WHERE schemaname = 'public'` });
  h.internal('RESTORE.rows.verdict', rows.out.trim() === '0', { rows_in_restored_database: rows.out.trim() }, 'a schema-only restore contains rows');

  // ---- comparison with the rehearsal baseline (informational: differences are reported, a human judges them) ----------------------
  const ref = readFileSync(refPath, 'utf8').split('\n').filter(Boolean);
  const a = new Set(lines); const b = new Set(ref);
  const onlyDump = lines.filter((l) => !b.has(l)); const onlyRef = ref.filter((l) => !a.has(l));
  writeFileSync(`${WORK}/comparison.json`, JSON.stringify({ reference_entries: ref.length, dump_entries: lines.length, identical: onlyDump.length === 0 && onlyRef.length === 0, only_in_dump: onlyDump, only_in_reference: onlyRef }, null, 1));
  h.internal('COMPARE.reference', true, { identical: onlyDump.length === 0 && onlyRef.length === 0, only_in_dump: onlyDump.length, only_in_reference: onlyRef.length, detail_file: 'comparison.json' });
  return finish(true);

  async function finish(reachedEnd) { await tail(reachedEnd); }
}

async function tail(reachedEnd) {
  const labelOk = run('docker', ['inspect', CNAME, '--format', '{{index .Config.Labels "aicall-verify"}}']).stdout.toString().trim() === runId;
  if (reachedEnd && labelOk) {
    h.docker('END.docker_rm', ['rm', '-f', '-v', CNAME]);
    const volsAfter = run('docker', ['volume', 'ls', '-q']).stdout.toString().split(/\r?\n/).filter(Boolean).sort();
    h.internal('END.volumes_after', JSON.stringify(volsAfter) === JSON.stringify(VOLS_BEFORE), { before: VOLS_BEFORE?.length, after: volsAfter.length });
    h.internal('END.container_gone', run('docker', ['inspect', CNAME]).status !== 0 && !(await portOpen()), {});
  }
  const rows = readFileSync(h.manifestPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const bad = rows.filter((r) => !r.ok).map((r) => `${r.stage_id}: ${r.why}`);
  const complete = reachedEnd && bad.length === 0;
  const verdict = reachedEnd ? validateManifest({ plan: JSON.parse(readFileSync(h.planPath, 'utf8')), manifestPath: h.manifestPath, comparePath: null, stageDir: h.stageDir, expectedPort: PORT }) : { ok: false, errors: ['stopped early: not every planned stage ran'], stages: rows.length };
  writeFileSync(`${WORK}/summary.json`, JSON.stringify({ runId, complete, validator_ok: verdict.ok, validator_errors: verdict.errors, failed_stages: bad, manifest_sha256: sha256(readFileSync(h.manifestPath)), dump_sha256: WANT_SHA, operator_stated: { account: ACCOUNT, operator: OPERATOR }, account_privileges_evidenced: Boolean(PREFLIGHT), dump_file_bytes: existsSync(DUMP) ? statSync(DUMP).size : null }, null, 1));
  for (const f of ['pw.txt', 'pgpass.conf']) rmSync(`${WORK}/${f}`, { force: true });
  const dest = join(ROOT, 'evidence', 'g2_real_schema_only', runId); mkdirSync(dirname(dest), { recursive: true }); cpSync(WORK, dest, { recursive: true });
  console.log(JSON.stringify({ runId, complete, validator_ok: verdict.ok, errors: verdict.errors.slice(0, 6), failed_stages: bad.slice(0, 10), evidence: dest }));
  process.exitCode = complete && verdict.ok ? 0 : 1;
}
main().catch((e) => {
  console.error('VALIDATOR ABORTED:', e.message); process.exitCode = 2;
  // never leave a container behind: remove it only if it carries THIS run's label
  if (run('docker', ['inspect', CNAME, '--format', '{{index .Config.Labels "aicall-verify"}}']).stdout.toString().trim() === runId) run('docker', ['rm', '-f', '-v', CNAME]);
});
