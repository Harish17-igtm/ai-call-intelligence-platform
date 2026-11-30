// Backend start preflight (READ-ONLY). Run by scripts/dev.ps1 before the API is started.
//   node scripts/preflight.mjs --env-file <path> --target staging|source
// It never writes anything and never prints credentials. Exit code 0 = safe to start, 1 = do not start.
//
// Why it exists: the API reads users.must_change_password (migration 020) on every authenticated request. If the API is started
// against a database that is missing it, the login page still works but every dashboard/recording request fails with a generic
// "service temporarily unavailable" (HTTP 503) and nothing says why. This check turns that into a clear message at startup.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', 'package.json'));
const { Client } = require('pg');

const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const envFile = arg('--env-file');
const target = arg('--target') ?? 'staging';
if (!envFile) { console.error('preflight: --env-file is required'); process.exit(2); }

const readEnv = (file) => Object.fromEntries(
  readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/)
    .filter((l) => /^\s*[A-Za-z_][A-Za-z0-9_]*\s*=/.test(l))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]; }),
);
const env = readEnv(envFile);

/** Columns the current API code reads at request time. Add a row here when a new migration becomes required. */
const REQUIRED_COLUMNS = [{ table: 'users', column: 'must_change_password', migration: '020_super_admin_provisioning' }];

const host = env.DB_HOST ?? '127.0.0.1';
const dbPort = Number(env.DB_PORT ?? 5432);
const dbName = env.DB_NAME ?? '';
const dbUser = env.DB_APP_USER ?? '';
const fail = (msg) => { console.error(`\nPREFLIGHT FAILED: ${msg}\n`); process.exit(1); };

console.log(`[preflight] target profile : ${target}`);
console.log(`[preflight] env file       : ${envFile}`);
console.log(`[preflight] database       : ${host}:${dbPort}/${dbName} (login role ${dbUser})`);
console.log(`[preflight] redis          : ${env.REDIS_HOST ?? '127.0.0.1'}:${env.REDIS_PORT ?? '6379'}`);
console.log(`[preflight] object storage : ${env.S3_ENDPOINT ?? '(AWS S3, no custom endpoint)'} / bucket ${env.S3_BUCKET ?? '?'}`);

if (target === 'staging' && dbName !== 'ai_call_staging') {
  fail(`target "staging" must use database ai_call_staging, but ${envFile} points at "${dbName}". Fix the env file or use "npm run dev:source" on purpose.`);
}
if (target === 'source' && dbName === 'ai_call_staging') {
  fail('target "source" must not point at ai_call_staging. Use "npm run dev" for staging.');
}

const tcp = (h, p, ms = 3000) => new Promise((resolve) => {
  const s = net.connect({ host: h, port: p });
  s.setTimeout(ms, () => { s.destroy(); resolve(false); });
  s.on('connect', () => { s.end(); resolve(true); });
  s.on('error', () => resolve(false));
});
const waitTcp = async (h, p, seconds) => { for (let i = 0; i < seconds; i += 1) { if (await tcp(h, p, 1000)) return true; await new Promise((r) => setTimeout(r, 1000)); } return false; };

// 1) PostgreSQL reachable (staging may be starting: wait up to 40 s) and schema compatible.
if (!(await waitTcp(host, dbPort, 40))) {
  fail(`PostgreSQL is not reachable at ${host}:${dbPort}. For staging, start Docker Desktop and the container aicall-staging-pg; for the source database, start the "postgresql-x64-18" Windows service.`);
}
const client = new Client({ host, port: dbPort, database: dbName, user: dbUser, password: env.DB_APP_PASSWORD, ssl: false, connectionTimeoutMillis: 8000, options: '-c default_transaction_read_only=on' });
try {
  await client.connect();
} catch (e) {
  fail(`could not log in to ${dbName} as ${dbUser}: ${String(e.code ?? '')} ${String(e.message ?? '').split('\n')[0].replace(env.DB_APP_PASSWORD ?? '\u0000', '<redacted>')}`);
}
try {
  await client.query('BEGIN READ ONLY');
  const who = (await client.query('SELECT current_database() AS db, current_user AS usr')).rows[0];
  if (who.db !== dbName) fail(`connected to "${who.db}" but the env file says "${dbName}".`);
  for (const r of REQUIRED_COLUMNS) {
    try {
      await client.query('SAVEPOINT s');
      await client.query(`SELECT ${r.column} FROM public.${r.table} LIMIT 0`);
      await client.query('RELEASE SAVEPOINT s');
      console.log(`[preflight] schema ok      : ${r.table}.${r.column}`);
    } catch (e) {
      await client.query('ROLLBACK TO SAVEPOINT s');
      if (e.code === '42703' || e.code === '42P01') {
        fail(`DATABASE SCHEMA TOO OLD: ${dbName} has no ${r.table}.${r.column} (needs migration ${r.migration}).\n` +
          `The API would answer every authenticated request with HTTP 503 "service temporarily unavailable".\n` +
          (target === 'source'
            ? 'This source scratch database is at migration level 001-017. Use "npm run dev" (staging) instead, or have the database owner review and apply the migration separately.'
            : 'Do not start the API against this database until the migration has been reviewed and applied by the database owner.'));
      }
      fail(`schema check failed on ${r.table}.${r.column}: SQLSTATE ${e.code ?? '?'}`);
    }
  }
  await client.query('ROLLBACK');
} finally {
  await client.end().catch(() => {});
}

// 2) Redis (rate limiting) reachable.
const redisHost = env.REDIS_HOST ?? '127.0.0.1'; const redisPort = Number(env.REDIS_PORT ?? 6379);
if (!(await waitTcp(redisHost, redisPort, 20))) {
  fail(`Redis is not reachable at ${redisHost}:${redisPort}. For staging, start the container aicall-staging-redis.`);
}
console.log('[preflight] redis ok');

// 3) Object storage: only a warning (dashboard and lists work without it; playback and upload need it).
if (env.S3_ENDPOINT) {
  try {
    const u = new URL(env.S3_ENDPOINT);
    if (await tcp(u.hostname, Number(u.port || (u.protocol === 'https:' ? 443 : 80)))) console.log('[preflight] storage reachable');
    else console.warn(`[preflight] WARNING: object storage ${u.host} is not reachable; recording playback and upload will fail until it is up.`);
  } catch { console.warn('[preflight] WARNING: S3_ENDPOINT is not a valid URL.'); }
}
console.log('[preflight] OK: safe to start');
