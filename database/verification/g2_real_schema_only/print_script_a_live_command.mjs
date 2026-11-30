#!/usr/bin/env node
// Prints the exact command that runs the CATALOG-ONLY Script A against the live source as the read-only account (no table privilege needed).
// Inputs are derived offline: the md5 of the repository's trigger-function bodies and the golden CHECK hashes recorded by the final rehearsal.
// Prints no secret; the password is typed at psql's prompt (-W).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { functionBodyHashes } from '../uuid_rehearsal/function_body_hashes.mjs';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const run = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'r20261129050914';
const golden = readFileSync(join(ROOT, 'evidence', 'uuid_rehearsal', run, 'stages', 'GOLD.generate.out'), 'utf8').split(/\r?\n/).find((l) => l.includes('=')).trim();
const v = { scope: 'live', ...functionBodyHashes(), golden_chk: golden };
if (!Object.values(v).every((x) => /^[A-Za-z0-9_=;]+$/.test(String(x)))) throw new Error('unexpected character in a variable value');
if (process.argv.includes('--json')) { console.log(JSON.stringify(v)); process.exit(0); }
console.log(`psql -X -W -h <HOST> -p <PORT> -U m1s_auditor -d ai_call_m1_scratch --csv -v ON_ERROR_STOP=1 ${Object.entries(v).map(([k, x]) => `-v ${k}="${x}"`).join(' ')} -f database/verification/uuid_rehearsal/script_a_catalog.sql > script_a_live_output.csv`);
