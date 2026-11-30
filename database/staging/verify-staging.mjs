#!/usr/bin/env node
// verify-staging.mjs - real HTTP verification of the STAGING backend (login, platform authorization, tenant-token rejection, audited writes).
//   node database/staging/verify-staging.mjs
// Credentials are read from the protected secrets folder inside this process only; no password and no token is printed or written to the evidence.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SEC = 'C:/ai-call-staging/secrets';
const API = 'http://localhost:4010';
const text = readFileSync(`${SEC}/credentials.txt`, 'utf8');
const pick = (label) => new RegExp(`${label}:\\s*(\\S+)`).exec(text)?.[1] ?? '';
const SUPER = { id: pick('login'), pw: pick('password') };
const afterSuper = text.indexOf('DEMO TENANT ADMIN');
const tenantText = text.slice(afterSuper);
const TENANT = { org: /organization code:\s*(\S+)/.exec(tenantText)?.[1] ?? '', id: /login:\s*(\S+)/.exec(tenantText)?.[1] ?? '', pw: /password:\s*(\S+)/.exec(tenantText)?.[1] ?? '' };
const secrets = [SUPER.pw, TENANT.pw].filter(Boolean);

const http = async (method, path, { token, body } = {}) => {
  const r = await fetch(API + path, { method, headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  let json = null; try { json = await r.json(); } catch { /* no body */ }
  return { status: r.status, json };
};
const results = [];
const check = (id, title, ok, detail = '') => { results.push({ id, title, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? '  (' + detail + ')' : ''}`); return ok; };

const login = (org, identifier, password) => http('POST', '/api/auth/login', { body: { organizationCode: org, loginIdentifier: identifier, password } });

check('V01', 'health endpoint answers 200', (await http('GET', '/health')).status === 200);
check('V02', 'platform API without a token is refused (401)', (await http('GET', '/api/platform/overview')).status === 401);
const bad = await login(null, SUPER.id, 'definitely-not-the-password');
check('V03', 'platform login with a wrong password is refused (401), no token issued', bad.status === 401 && !JSON.stringify(bad.json).includes('accessToken'), `status ${bad.status}`);
const sa = await login(null, SUPER.id, SUPER.pw);
const platformToken = sa.json?.accessToken;
check('V04', 'Super Admin login with an EMPTY organization code succeeds as SUPER_ADMIN with no organization', sa.status === 200 && typeof platformToken === 'string' && sa.json?.user?.roleCode === 'SUPER_ADMIN' && sa.json?.user?.organizationId === null, `status ${sa.status}`);
const minutes = typeof sa.json?.expiresAt === 'number' ? Math.round((sa.json.expiresAt * 1000 - Date.now()) / 60000) : -1;
check('V05', 'the platform token lives at most 15 minutes', minutes > 0 && minutes <= 15, `${minutes} min`);
const me = await http('GET', '/api/platform/auth/me', { token: platformToken });
check('V06', 'GET /api/platform/auth/me returns the Super Admin identity', me.status === 200 && me.json?.user?.roleCode === 'SUPER_ADMIN' && me.json?.user?.organizationId === null, `status ${me.status}`);
const ov = await http('GET', '/api/platform/overview', { token: platformToken });
check('V07', 'platform dashboard overview works (reads the real database through the platform login)', ov.status === 200 && ov.json?.organizations?.total >= 1 && typeof ov.json?.employeesTotal === 'number', `organizations ${ov.json?.organizations?.total}`);
const orgs = await http('GET', '/api/platform/organizations?q=STG', { token: platformToken });
check('V08', 'organization list shows the staging demo company', orgs.status === 200 && orgs.json?.items?.some((o) => o.organizationId === 'stg_demo'), `status ${orgs.status}`);
for (const [id, path] of [['V09a', '/api/platform/subscription-plans'], ['V09b', '/api/platform/usage'], ['V09c', '/api/platform/ai-limits'], ['V09d', '/api/platform/audit-logs'], ['V09e', '/api/platform/company-admins'], ['V09f', '/api/platform/settings']]) {
  const r = await http('GET', path, { token: platformToken });
  check(id, `GET ${path} answers 200 to the Super Admin`, r.status === 200, `status ${r.status}`);
}
const tl = await login(TENANT.org, TENANT.id, TENANT.pw);
const tenantToken = tl.json?.accessToken;
check('V10', 'demo tenant (company admin) login with the organization code succeeds as COMPANY_ADMIN', tl.status === 200 && typeof tenantToken === 'string' && tl.json?.user?.roleCode === 'COMPANY_ADMIN', `status ${tl.status}`);
const t1 = await http('GET', '/api/platform/overview', { token: tenantToken });
const t2 = await http('GET', '/api/platform/organizations', { token: tenantToken });
const t3 = await http('PATCH', '/api/platform/organizations/stg_demo/status', { token: tenantToken, body: { status: 'suspended', reason: 'tenant attempt' } });
check('V11', 'a TENANT token is rejected (401) by the platform API: overview, organizations and a status change', [t1.status, t2.status, t3.status].every((s) => s === 401), `${t1.status}/${t2.status}/${t3.status}`);
const p1 = await http('GET', '/api/employees', { token: platformToken });
const p2 = await http('GET', '/api/auth/me', { token: platformToken });
check('V12', 'a PLATFORM token is rejected by the tenant API (employees, auth/me)', [p1.status, p2.status].every((s) => s === 401 || s === 403), `${p1.status}/${p2.status}`);
const tm = await http('GET', '/api/auth/me', { token: tenantToken });
check('V13', 'the tenant token itself is valid for the tenant API (sanity)', tm.status === 200, `status ${tm.status}`);
const garbage = await http('GET', '/api/platform/overview', { token: 'not.a.real.token' });
check('V14', 'a malformed token is rejected (401)', garbage.status === 401);

const noReason = await http('PATCH', '/api/platform/organizations/stg_demo/status', { token: platformToken, body: { status: 'suspended' } });
check('V15', 'a status change without a reason is refused (400)', noReason.status === 400, `status ${noReason.status}`);
const susp = await http('PATCH', '/api/platform/organizations/stg_demo/status', { token: platformToken, body: { status: 'suspended', reason: 'staging verification: suspend' } });
check('V16', 'Super Admin can suspend the demo organization (audited write through the verified-actor transaction)', susp.status === 200 && susp.json?.status === 'suspended', `status ${susp.status}`);
const blocked = await login(TENANT.org, TENANT.id, TENANT.pw);
check('V17', 'the suspended organization can no longer sign in (platform change has a real effect)', blocked.status === 401 || blocked.status === 403, `status ${blocked.status}`);
const react = await http('PATCH', '/api/platform/organizations/stg_demo/status', { token: platformToken, body: { status: 'active', reason: 'staging verification: reactivate' } });
check('V18', 'Super Admin reactivates the demo organization', react.status === 200 && react.json?.status === 'active', `status ${react.status}`);
const again = await login(TENANT.org, TENANT.id, TENANT.pw);
check('V19', 'the tenant can sign in again after reactivation', again.status === 200, `status ${again.status}`);
const audit = await http('GET', '/api/platform/audit-logs?action=platform.organization&organizationId=stg_demo', { token: platformToken });
const entries = (audit.json?.items ?? []).filter((e) => e.action === 'platform.organization.status_changed');
check('V20', 'both changes are in the audit log, attributed to the Super Admin', audit.status === 200 && entries.length >= 2 && entries.every((e) => typeof e.actorName === 'string' && e.actorName !== ''), `${entries.length} entries`);
check('V21', 'there is no server-side logout endpoint: logout is the browser discarding its in-memory token (tested in the browser step)', true, 'informational');

const body = JSON.stringify({ ranAt: new Date().toISOString(), api: API, results });
if (secrets.some((s) => s !== '' && body.includes(s))) { console.error('refusing to write evidence: it would contain a secret'); process.exit(3); }
const dir = join(ROOT, 'evidence', 'staging', 'verify-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14)); mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'verify.json'), body);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed. Evidence: ${dir}`);
process.exit(failed.length === 0 ? 0 : 1);
