// function_body_hashes.mjs - computes the md5 of each trigger-function body exactly as PostgreSQL stores it
// (prosrc = the text between the dollar quotes), with CR removed, from the REPOSITORY SQL text.
// Usage: node function_body_hashes.mjs   -> prints JSON {md5_protect, md5_sync_mgr, md5_sync_rec, md5_updated_at}
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const md5 = (text) => createHash('md5').update(Buffer.from(text.replace(/\r/g, ''), 'utf8')).digest('hex');

export function functionBodyHashes() {
  const sync = readFileSync(join(root, 'database', 'uuid_migration', 'sync_post_cutover.sql'), 'utf8');
  const m013 = readFileSync(join(root, 'database', 'migrations', '013_create_indexes_and_constraints.sql'), 'utf8');
  const body = (sql, rx, label) => {
    const m = rx.exec(sql);
    if (!m) throw new Error(`function body not found in repository source: ${label}`);
    return m[1];
  };
  return {
    md5_protect: md5(body(sync, /CREATE FUNCTION public\.employees_protect_uuid\(\)[\s\S]*?\$fn\$([\s\S]*?)\$fn\$/, 'employees_protect_uuid')),
    md5_sync_mgr: md5(body(sync, /CREATE FUNCTION public\.employees_sync_manager_link\(\)[\s\S]*?\$fn\$([\s\S]*?)\$fn\$/, 'employees_sync_manager_link')),
    md5_sync_rec: md5(body(sync, /CREATE FUNCTION public\.call_recordings_sync_employee_link\(\)[\s\S]*?\$fn\$([\s\S]*?)\$fn\$/, 'call_recordings_sync_employee_link')),
    md5_updated_at: md5(body(m013, /CREATE FUNCTION set_updated_at\(\)[\s\S]*?AS \$\$([\s\S]*?)\$\$/, 'set_updated_at')),
  };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('function_body_hashes.mjs')) {
  console.log(JSON.stringify(functionBodyHashes()));
}
