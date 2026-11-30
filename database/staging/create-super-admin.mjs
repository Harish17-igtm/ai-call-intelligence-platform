// Create ONE Super Admin on STAGING (database ai_call_staging only). You type the details here; the password never leaves this computer.
//
//   node database/staging/create-super-admin.mjs --check    (read-only: lists existing Super Admins, creates nothing)
//   node database/staging/create-super-admin.mjs            (asks for name, email and the password twice, then creates it)
// Run both from the project root (C:\Ai-call).
//
// Why it uses the staging administrator login (postgres) for the one INSERT: the database rule (migration 012, trigger
// users_enforce_role_rules) allows only a superuser or an ai_call_platform member to create a SUPER_ADMIN, and the platform login has no
// INSERT right on users (migration 019). The tenant application can never create one. --check uses the read-only platform login instead.
//
// What it does (one transaction):
//   * refuses any database other than ai_call_staging;
//   * refuses an email that already belongs to a platform account (case-insensitive);
//   * hashes the password with Argon2id using exactly the application's settings (m=19456, t=2, p=1);
//   * inserts exactly one row: organization_id NULL, role SUPER_ADMIN, status active, and requires exactly 1 row to be created.
// The password and the hash are never printed or logged. The platform database password comes from the root .env and the postgres
// password from C:\ai-call-staging\secrets\pgpass.conf (outside the repository), in memory only. Not written to the audit log
// (the audit table accepts only application-written entries).
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(ROOT, 'backend', 'package.json'));
const argon2 = require('argon2');
const { Client } = require('pg');

const SEC = 'C:/ai-call-staging/secrets';
const CHECK_ONLY = process.argv.slice(2).includes('--check');
const MIN_CHARS = 12; const MAX_BYTES = 1024;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const HOST = '127.0.0.1'; const PORT = 56500; const DB = 'ai_call_staging';

const envFile = Object.fromEntries(readFileSync(join(ROOT, '.env'), 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const pgpassPassword = (user) => {
  const line = readFileSync(`${SEC}/pgpass.conf`, 'utf8').split(/\r?\n/).find((l) => l.split(':')[3] === user);
  if (!line) throw new Error(`no ${user} entry in pgpass.conf`);
  return line.split(':').slice(4).join(':');
};

function askHidden(prompt) {
  return new Promise((resolvePrompt, reject) => {
    if (!process.stdin.isTTY) { reject(new Error('This tool needs an interactive terminal (so the password can be typed hidden).')); return; }
    process.stdout.write(prompt);
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    let value = '';
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', onData); process.stdout.write('\n'); resolvePrompt(value); return; }
        if (ch === '\u0003') { process.stdin.setRawMode(false); process.stdout.write('\nCancelled.\n'); process.exit(130); }
        if (ch === '\u0008' || ch === '\u007f') { value = value.slice(0, -1); continue; }
        value += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

async function check() {
  const c = new Client({ host: HOST, port: PORT, database: DB, user: 'm1s_platform', password: envFile.DB_PLATFORM_PASSWORD, ssl: false, options: '-c default_transaction_read_only=on' });
  await c.connect();
  try {
    await c.query('BEGIN READ ONLY');
    const rows = (await c.query("SELECT u.user_id::text AS user_id, u.full_name, u.status, to_char(u.created_at, 'YYYY-MM-DD HH24:MI') AS created FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE r.role_code = 'SUPER_ADMIN' ORDER BY u.user_id")).rows;
    await c.query('ROLLBACK');
    console.log(`Database ${DB}: ${rows.length} Super Admin account(s)`);
    for (const r of rows) console.log(`  user ${r.user_id}  ${r.full_name}  [${r.status}]  created ${r.created}`);
    console.log('CHECK ONLY: nothing was created or changed.');
  } finally { await c.end().catch(() => {}); }
}

async function create() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const fullName = (await rl.question('Full name: ')).trim();
  const email = (await rl.question('Email (this is the login ID): ')).trim().toLowerCase();
  rl.close();
  if (fullName.length < 1 || fullName.length > 150 || /[\u0000-\u001F\u007F]/.test(fullName)) throw new Error('The name must be 1-150 characters. Nothing was created.');
  if (!EMAIL.test(email) || email.length > 255) throw new Error('That is not a valid email address. Nothing was created.');
  const first = await askHidden('Password (hidden, at least 12 characters): ');
  if (first.length < MIN_CHARS) throw new Error(`The password must have at least ${MIN_CHARS} characters. Nothing was created.`);
  if (Buffer.byteLength(first, 'utf8') > MAX_BYTES) throw new Error('The password is too long. Nothing was created.');
  if ((await askHidden('Type it again to confirm (hidden): ')) !== first) throw new Error('The two passwords do not match. Nothing was created.');
  const rl2 = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ok = (await rl2.question(`Create SUPER ADMIN "${fullName}" <${email}> on ${DB}? Type YES to continue: `)).trim();
  rl2.close();
  if (ok !== 'YES') throw new Error('Not confirmed. Nothing was created.');

  const hash = await argon2.hash(first, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1, saltLength: 16, hashLength: 32 });
  const c = new Client({ host: HOST, port: PORT, database: DB, user: 'postgres', password: pgpassPassword('postgres'), ssl: false });
  await c.connect();
  try {
    await c.query('BEGIN');
    const who = (await c.query('SELECT current_database() AS db, current_user AS usr')).rows[0];
    if (who.db !== DB) throw new Error(`Connected to "${who.db}", expected ${DB}. Nothing was created.`);
    const dup = (await c.query('SELECT 1 FROM public.users WHERE organization_id IS NULL AND lower(email) = $1', [email])).rowCount;
    if (dup > 0) throw new Error('A platform account with that email already exists. Nothing was created.');
    const ins = await c.query(
      "INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status) VALUES (NULL, (SELECT role_id FROM public.roles WHERE role_code = 'SUPER_ADMIN'), $1, $2, $3, 'active') RETURNING user_id::text AS user_id",
      [fullName, email, hash]);
    if (ins.rowCount !== 1) throw new Error('Expected exactly 1 row to be created; rolled back.');
    const verify = (await c.query('SELECT r.role_code, u.organization_id, u.status FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE u.user_id = $1', [ins.rows[0].user_id])).rows[0];
    if (verify.role_code !== 'SUPER_ADMIN' || verify.organization_id !== null || verify.status !== 'active') throw new Error('The new account did not verify as an active SUPER_ADMIN; rolled back.');
    await c.query('COMMIT');
    console.log(`Done. Super Admin created: user ${ins.rows[0].user_id} (${email}).`);
    console.log('Sign in at the common login page with the Organization code LEFT BLANK, this email and the password you typed.');
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  } finally { await c.end().catch(() => {}); }
}

try {
  if (CHECK_ONLY) await check(); else await create();
} catch (e) {
  console.error('FAILED: ' + String(e.message).split('\n')[0]);
  process.exitCode = 1;
}
