// e2e.mjs - end-to-end phase of the platform rehearsal: the REAL backend (tsx src/server.ts) over HTTP, the real single login endpoint,
// a real disposable Redis for the platform login rate limiter, and the real disposable PostgreSQL. Every step is a declared, hash-chained
// stage; HTTP results are recorded as in-process stages. Tokens and passwords are never written to the evidence (a final scan proves it).
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { closeSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const HTTP_CHECKS = Array.from({ length: 17 }, (_, i) => `H${String(i + 1).padStart(2, '0')}`);
// organization creation, first-login password change, subscription assignment and expiry (migration 020), run right after H11
const NEW_CHECKS = Array.from({ length: 10 }, (_, i) => `H${String(i + 18)}`);
export const E2E_STAGE_IDS = ['lookup_setup', 'hash', 'users', 'redis_run', 'backend_start', ...HTTP_CHECKS.slice(0, 11), ...NEW_CHECKS, 'suspend_actor', 'H12', 'restore_actor', ...HTTP_CHECKS.slice(12),
  'redis_stop', 'backend_stop', 'redis_rm', 'secrets_scan'].filter((v, i, a) => a.indexOf(v) === i).map((s) => `E2E.${s}`);

export async function runE2E({ h, WORK, DB, PORT, BACKEND, ROOT, pw, runId, sleepMs, volumesBefore }) {
  const portOpen = (port) => new Promise((res) => { const sk = net.connect(port, '127.0.0.1'); sk.on('connect', () => { sk.destroy(); res(true); }); sk.on('error', () => res(false)); });
  const RPORT = 56379; const APORT = 40100 + Math.floor(Math.random() * 800); const RNAME = `aicall-redis-${runId}`;
  if (await portOpen(APORT) || await portOpen(RPORT)) throw new Error('a port needed by the end-to-end phase is already in use; refusing to start');
  const secrets = [];
  const q = (s) => s.replace(/'/g, "''");

  // the login lookup function needs its owner (BYPASSRLS, NOLOGIN) and column grants, exactly as M1R_dd04_scratch_setup.sql provisions them
  const lk = `${WORK}/_lookup.sql`;
  writeFileSync(lk, `GRANT USAGE ON SCHEMA public TO m1s_lookup_owner;
GRANT SELECT (user_id, organization_id, status, password_hash, email, role_id) ON public.users TO m1s_lookup_owner;
GRANT SELECT (role_id, role_code) ON public.roles TO m1s_lookup_owner;
GRANT SELECT (organization_id, status, organization_code) ON public.organizations TO m1s_lookup_owner;
GRANT SELECT (user_id, employee_code) ON public.employees TO m1s_lookup_owner;
GRANT CREATE ON SCHEMA public TO m1s_lookup_owner;
ALTER FUNCTION public.auth_find_login_accounts(text, text) OWNER TO m1s_lookup_owner;
REVOKE CREATE ON SCHEMA public FROM m1s_lookup_owner;
`);
  h.psql({ id: 'E2E.lookup_setup', user: 'postgres', db: DB, file: lk, csv: false }); rmSync(lk, { force: true });

  const superPw = randomBytes(18).toString('base64url'); const adminPw = randomBytes(18).toString('base64url'); secrets.push(superPw, adminPw);
  const baseEnv = { NODE_ENV: 'test', DB_HOST: '127.0.0.1', DB_PORT: String(PORT), DB_NAME: DB, DB_APP_USER: 'm1s_app', DB_APP_PASSWORD: pw.m1s_app,
    DB_PLATFORM_USER: 'm1s_platform', DB_PLATFORM_PASSWORD: pw.m1s_platform, JWT_SECRET: randomBytes(32).toString('hex'), PLATFORM_JWT_SECRET: randomBytes(32).toString('hex'),
    PLATFORM_RATE_LIMIT_HMAC_SECRET: randomBytes(32).toString('hex'), JWT_ACCESS_EXPIRES_IN: '15m', JWT_REFRESH_EXPIRES_IN: '7d', CORS_ORIGIN: 'http://localhost:3000',
    S3_BUCKET: 'unused-bucket', S3_ENDPOINT: '', S3_ACCESS_KEY: '', S3_SECRET_KEY: '', REDIS_HOST: '127.0.0.1', REDIS_PORT: String(RPORT), REDIS_PASSWORD: '', PORT: String(APORT) };
  secrets.push(baseEnv.JWT_SECRET, baseEnv.PLATFORM_JWT_SECRET, baseEnv.PLATFORM_RATE_LIMIT_HMAC_SECRET);
  const TSX = join(BACKEND, 'node_modules', 'tsx', 'dist', 'cli.mjs');

  // password hashes made by the application's own hashing function
  const hs = `${WORK}/_hash.mts`; const hashOut = `${WORK}/_hashes.json`;
  const passwordModule = 'file:///' + join(BACKEND, 'src', 'modules', 'auth', 'password.service.ts').split('\\').join('/');
  writeFileSync(hs, `import { writeFileSync } from 'node:fs';
import { hashPassword } from '${passwordModule}';
writeFileSync(process.env['E2E_OUT'] ?? '', JSON.stringify({ s: await hashPassword(process.env['E2E_SUPER_PW'] ?? ''), a: await hashPassword(process.env['E2E_ADMIN_PW'] ?? '') }));
`);
  h.stage({ id: 'E2E.hash', exe: process.execPath, cwd: BACKEND, env: { ...baseEnv, E2E_SUPER_PW: superPw, E2E_ADMIN_PW: adminPw, E2E_OUT: hashOut }, args: [TSX, hs] });
  rmSync(hs, { force: true });
  const hashes = JSON.parse(readFileSync(hashOut, 'utf8')); rmSync(hashOut, { force: true });
  const us = `${WORK}/_users.sql`;
  const role = (code) => `(SELECT role_id FROM public.roles WHERE role_code = '${code}')`;
  writeFileSync(us, `INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status) VALUES
 (NULL, ${role('SUPER_ADMIN')}, 'E2E Super Admin', 'e2e.super@example.test', '${q(hashes.s)}', 'active'),
 ('uuidtest_org_a', ${role('COMPANY_ADMIN')}, 'E2E Company Admin', 'e2e.admin@example.test', '${q(hashes.a)}', 'active');
`);
  h.psql({ id: 'E2E.users', user: 'postgres', db: DB, file: us, csv: false }); rmSync(us, { force: true });

  h.docker('E2E.redis_run', ['run', '-d', '--name', RNAME, '--label', `aicall-verify=${runId}`, '--tmpfs', '/data', '-p', `127.0.0.1:${RPORT}:6379`, 'redis:7.4-alpine', 'redis-server', '--save', '', '--appendonly', 'no']);
  sleepMs(2500);

  const outLog = `${WORK}/backend.out.log`; const errLog = `${WORK}/backend.err.log`;
  const fdOut = openSync(outLog, 'a'); const fdErr = openSync(errLog, 'a');
  const backend = spawn(process.execPath, [TSX, 'src/server.ts'], { cwd: BACKEND, env: { ...process.env, ...baseEnv }, stdio: ['ignore', fdOut, fdErr] });
  const base = `http://127.0.0.1:${APORT}`;
  const http = async (method, path, { token, body } = {}) => {
    const r = await fetch(base + path, { method, headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25000) });
    let json = null; try { json = await r.json(); } catch { /* no body */ }
    return { status: r.status, json };
  };
  let up = false;
  for (let i = 0; i < 90 && !up; i += 1) { await new Promise((r) => setTimeout(r, 1000)); try { up = (await http('GET', '/health')).status === 200; } catch { /* not ready */ } }
  h.internal('E2E.backend_start', up, { port: APORT, healthy: up }, up ? '' : 'the backend did not become healthy');

  const rec = (id, ok, detail) => h.internal(`E2E.${id}`, ok, detail, ok ? '' : `failed: ${JSON.stringify(detail).slice(0, 300)}`);
  // the unified login: no organization code (null, exactly as the frontend sends it) means a platform login
  const body = (identifier, password, org) => ({ organizationCode: org ?? null, loginIdentifier: identifier, password });
  const SUPER = 'e2e.super@example.test';
  let pt = ''; let tt = '';
  const guard = async (ids, fn) => { if (!up) { ids.forEach((id) => rec(id, false, { skipped: 'backend not running' })); return; } try { await fn(); } catch (e) { ids.forEach((id) => { try { rec(id, false, { error: String(e?.message ?? e).slice(0, 200) }); } catch { /* already recorded */ } }); } };

  await guard(['H01', 'H02', 'H03', 'H04', 'H05', 'H06', 'H07', 'H08', 'H09', 'H10', 'H11'], async () => {
    rec('H01', (await http('GET', '/health')).status === 200, { endpoint: '/health' });
    const bad = await http('POST', '/api/auth/login', { body: body(SUPER, 'wrong-password-wrong') });
    rec('H02', bad.status === 401 && bad.json?.error?.code === 'INVALID_CREDENTIALS', { status: bad.status, code: bad.json?.error?.code });
    const good = await http('POST', '/api/auth/login', { body: body(SUPER, superPw) });
    pt = good.json?.accessToken ?? ''; secrets.push(pt);
    rec('H03', good.status === 200 && good.json?.user?.roleCode === 'SUPER_ADMIN' && good.json?.user?.organizationId === null && pt !== '', { status: good.status, role: good.json?.user?.roleCode });
    const ov = await http('GET', '/api/platform/overview', { token: pt });
    rec('H04', ov.status === 200 && ov.json?.organizations?.total >= 2 && ov.json?.employeesTotal >= 10, { status: ov.status, organizations: ov.json?.organizations?.total });
    const me = await http('GET', '/api/platform/auth/me', { token: pt });
    rec('H05', me.status === 200 && me.json?.user?.roleCode === 'SUPER_ADMIN' && me.json?.user?.fullName === 'E2E Super Admin', { status: me.status });
    const t = await http('POST', '/api/auth/login', { body: body('e2e.admin@example.test', adminPw, 'UUID-TEST-A') });
    tt = t.json?.accessToken ?? ''; secrets.push(tt);
    rec('H06', t.status === 200 && t.json?.user?.roleCode === 'COMPANY_ADMIN' && t.json?.user?.organizationId === 'uuidtest_org_a', { status: t.status, role: t.json?.user?.roleCode });
    const tp = [await http('GET', '/api/platform/overview', { token: tt }), await http('GET', '/api/platform/organizations', { token: tt }), await http('GET', '/api/platform/auth/me', { token: tt })];
    rec('H07', tp.every((r) => r.status === 401), { statuses: tp.map((r) => r.status) });
    const pr = [await http('GET', '/api/employees', { token: pt }), await http('GET', '/api/auth/me', { token: pt }), await http('GET', '/api/dashboard/stats', { token: pt })];
    rec('H08', pr.every((r) => r.status === 401), { statuses: pr.map((r) => r.status) });
    rec('H09', (await http('GET', '/api/platform/overview')).status === 401, {});
    const sus = await http('PATCH', '/api/platform/organizations/uuidtest_org_b/status', { token: pt, body: { status: 'suspended', reason: 'e2e check' } });
    const res = await http('PATCH', '/api/platform/organizations/uuidtest_org_b/status', { token: pt, body: { status: 'active', reason: 'e2e restore' } });
    const logs = await http('GET', '/api/platform/audit-logs?action=platform.organization', { token: pt });
    rec('H10', sus.status === 200 && res.status === 200 && logs.status === 200
      && logs.json?.items?.some((i) => i.action === 'platform.organization.status_changed' && i.actorName === 'E2E Super Admin' && i.organizationId === 'uuidtest_org_b'),
      { suspend: sus.status, restore: res.status, audit_rows: logs.json?.items?.length });
    const tw = await http('PATCH', '/api/platform/organizations/uuidtest_org_a/status', { token: tt, body: { status: 'suspended', reason: 'attempt' } });
    rec('H11', tw.status === 401, { status: tw.status });
  });

  await guard(NEW_CHECKS, async () => {
    const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const CODE = 'E2E-NEW-ORG'; const ADMIN_EMAIL = 'new.admin@example.test';
    const create = await http('POST', '/api/platform/organizations', { token: pt, body: { companyName: 'E2E New Organization', organizationCode: CODE, admin: { fullName: 'E2E New Admin', email: ' New.Admin@Example.TEST ' } } });
    const tempPw = create.json?.temporaryPassword ?? ''; const newOrg = create.json?.organizationId ?? ''; secrets.push(tempPw);
    rec('H18', create.status === 201 && /^org_[0-9a-f]{24}$/.test(newOrg) && tempPw.length === 20 && create.json?.mustChangePassword === true && create.json?.admin?.email === ADMIN_EMAIL,
      { status: create.status, id_shape_ok: /^org_[0-9a-f]{24}$/.test(newOrg), password_length: tempPw.length });
    const dup = await http('POST', '/api/platform/organizations', { token: pt, body: { companyName: 'Another', organizationCode: CODE.toLowerCase(), admin: { fullName: 'X Y', email: 'other.admin@example.test' } } });
    const listed = await http('GET', '/api/platform/organizations?q=E2E-NEW', { token: pt });
    rec('H19', dup.status === 409 && listed.json?.items?.filter((o) => o.organizationCode.toLowerCase() === CODE.toLowerCase()).length === 1, { duplicate_status: dup.status, organizations_with_that_code: listed.json?.items?.length });
    const first = await http('POST', '/api/auth/login', { body: body(ADMIN_EMAIL, tempPw, CODE) });
    const t1 = first.json?.accessToken ?? ''; secrets.push(t1);
    rec('H20', first.status === 200 && first.json?.user?.roleCode === 'COMPANY_ADMIN' && first.json?.user?.organizationId === newOrg && t1 !== '', { status: first.status, role: first.json?.user?.roleCode });
    const blocked = [await http('GET', '/api/auth/me', { token: t1 }), await http('GET', '/api/employees', { token: t1 }), await http('GET', '/api/dashboard/stats', { token: t1 })];
    rec('H21', blocked.every((r) => r.status === 403 && r.json?.error?.code === 'PASSWORD_CHANGE_REQUIRED'), { statuses: blocked.map((r) => r.status), codes: blocked.map((r) => r.json?.error?.code) });
    const NEWPW = randomBytes(15).toString('base64url') + 'aB9'; secrets.push(NEWPW);
    const weak = await http('POST', '/api/auth/change-password', { token: t1, body: { currentPassword: tempPw, newPassword: 'short' } });
    const wrong = await http('POST', '/api/auth/change-password', { token: t1, body: { currentPassword: 'not-the-temporary-password', newPassword: NEWPW } });
    const same = await http('POST', '/api/auth/change-password', { token: t1, body: { currentPassword: tempPw, newPassword: tempPw } });
    const changed = await http('POST', '/api/auth/change-password', { token: t1, body: { currentPassword: tempPw, newPassword: NEWPW } });
    const t2 = changed.json?.accessToken ?? ''; secrets.push(t2);
    rec('H22', weak.status === 422 && wrong.status === 403 && same.status === 422 && changed.status === 200 && t2 !== '' && changed.json?.user?.organizationId === newOrg,
      { weak: weak.status, wrong_current: wrong.status, reuse_temporary: same.status, valid: changed.status });
    const meNew = await http('GET', '/api/auth/me', { token: t2 });
    const oldLogin = await http('POST', '/api/auth/login', { body: body(ADMIN_EMAIL, tempPw, CODE) });
    const newLogin = await http('POST', '/api/auth/login', { body: body(ADMIN_EMAIL, NEWPW, CODE) });
    rec('H23', meNew.status === 200 && oldLogin.status === 401 && newLogin.status === 200, { me_with_new_token: meNew.status, temporary_password_login: oldLogin.status, new_password_login: newLogin.status });
    const audit = await http('GET', `/api/platform/audit-logs?action=platform.organization.created&organizationId=${newOrg}`, { token: pt });
    const entry = audit.json?.items?.find((i) => i.action === 'platform.organization.created');
    rec('H24', audit.status === 200 && entry?.actorName === 'E2E Super Admin' && !JSON.stringify(audit.json).includes(tempPw), { audit_status: audit.status, attributed_to_super_admin: entry?.actorName === 'E2E Super Admin' });
    // subscriptions: a plan is assigned separately; an expired subscription blocks tenant access, a renewal restores it
    const plans = await http('GET', '/api/platform/subscription-plans', { token: pt });
    const planId = plans.json?.items?.find((x) => x.planCode === 'IT-FIXTURE')?.planId ?? '';
    const noSub = await http('GET', '/api/auth/me', { token: t2 });
    const assignExpired = await http('POST', `/api/platform/organizations/${newOrg}/subscription`, { token: pt, body: { planId, startDate: day(-30), endDate: day(-1), status: 'active' } });
    const afterExpired = await http('GET', '/api/auth/me', { token: t2 });
    const superWhileBlocked = await http('GET', '/api/platform/overview', { token: pt });
    rec('H25', noSub.status === 200 && assignExpired.status === 201 && afterExpired.status === 403 && afterExpired.json?.error?.code === 'SUBSCRIPTION_INACTIVE' && superWhileBlocked.status === 200,
      { before_any_subscription: noSub.status, assign_expired: assignExpired.status, tenant_after_expiry: afterExpired.status, super_admin_unaffected: superWhileBlocked.status });
    const second = await http('POST', `/api/platform/organizations/${newOrg}/subscription`, { token: pt, body: { planId, startDate: day(0), status: 'active' } });
    const renew = await http('PATCH', `/api/platform/organizations/${newOrg}/subscription`, { token: pt, body: { endDate: day(30), reason: 'e2e renewal' } });
    const afterRenew = await http('GET', '/api/auth/me', { token: t2 });
    const detail = await http('GET', `/api/platform/organizations/${newOrg}`, { token: pt });
    rec('H26', second.status === 409 && renew.status === 200 && afterRenew.status === 200 && detail.json?.subscription?.endDate === day(30) && /^\d{4}-\d{2}-\d{2}$/.test(detail.json?.subscription?.startDate ?? '')
      && detail.json?.subscription?.limits?.maxEmployees === 20,
      { second_current_subscription: second.status, renew: renew.status, tenant_after_renewal: afterRenew.status, end_date: detail.json?.subscription?.endDate });
    const cancel = await http('PATCH', `/api/platform/organizations/${newOrg}/subscription`, { token: pt, body: { status: 'cancelled', reason: 'e2e cancel' } });
    const afterCancel = await http('GET', '/api/auth/me', { token: t2 });
    const reviveTry = await http('PATCH', `/api/platform/organizations/${newOrg}/subscription`, { token: pt, body: { status: 'active', reason: 'try to revive' } });
    const reassign = await http('POST', `/api/platform/organizations/${newOrg}/subscription`, { token: pt, body: { planId, startDate: day(0), status: 'trial' } });
    const afterReassign = await http('GET', '/api/auth/me', { token: t2 });
    rec('H27', cancel.status === 200 && afterCancel.status === 403 && reviveTry.status === 404 && reassign.status === 201 && afterReassign.status === 200,
      { cancel: cancel.status, tenant_after_cancel: afterCancel.status, revive_cancelled: reviveTry.status, new_subscription: reassign.status, tenant_after_new_subscription: afterReassign.status });
  });

  // an actor suspended AFTER the token was issued is refused immediately (the token alone is not enough)
  h.psql({ id: 'E2E.suspend_actor', user: 'postgres', db: DB, csv: false, sql: `UPDATE public.users SET status = 'suspended' WHERE email = '${SUPER}'` });
  await guard(['H12'], async () => {
    const r = await http('GET', '/api/platform/overview', { token: pt });
    rec('H12', r.status === 401, { status_while_suspended: r.status });
  });
  h.psql({ id: 'E2E.restore_actor', user: 'postgres', db: DB, csv: false, sql: `UPDATE public.users SET status = 'active' WHERE email = '${SUPER}'` });

  await guard(['H13', 'H14', 'H15', 'H16', 'H17'], async () => {
    // failed-attempt limit per identifier: 5 failures allowed, the 6th attempt is refused
    const idLimit = []; for (let i = 0; i < 6; i += 1) idLimit.push((await http('POST', '/api/auth/login', { body: body('e2e.rate@example.test', 'wrong-password-wrong') })).status);
    rec('H13', idLimit.slice(0, 5).every((s) => s === 401) && idLimit[5] === 429, { statuses: idLimit });
    // per-IP limit: 10 requests per window in total (8 already sent by this run), so the 11th is refused
    const ipLimit = []; for (let i = 0; i < 4; i += 1) ipLimit.push((await http('POST', '/api/auth/login', { body: body(`e2e.other${i}@example.test`, 'wrong-password-wrong') })).status);
    rec('H14', ipLimit[0] === 401 && ipLimit[1] === 401 && ipLimit[2] === 429 && ipLimit[3] === 429, { statuses: ipLimit });
    const locked = await http('POST', '/api/auth/login', { body: body(SUPER, superPw) });
    rec('H15', locked.status === 429, { correct_credentials_status_while_limited: locked.status });
    // Redis down: platform login must FAIL SAFE (never fall back to an unlimited login); token-protected routes keep working
    h.docker('E2E.redis_stop', ['stop', RNAME]);
    const down = await http('POST', '/api/auth/login', { body: body(SUPER, superPw) });
    rec('H16', down.status === 503, { login_status_with_redis_down: down.status });
    const still = await http('GET', '/api/platform/overview', { token: pt });
    rec('H17', still.status === 200, { overview_status_with_redis_down: still.status });
  });
  if (!h.seen.has('E2E.redis_stop')) h.docker('E2E.redis_stop', ['stop', RNAME]);

  // stop the backend, remove the Redis container (this run's label only), prove nothing secret reached the evidence
  const exited = new Promise((res) => { backend.once('exit', () => res(true)); setTimeout(() => res(false), 15000); });
  // kill the whole process tree: tsx starts the server as a child process, which survives a plain kill of the wrapper on Windows
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(backend.pid), '/T', '/F']); else backend.kill();
  const stopped = (await exited) && !(await portOpen(APORT)); closeSync(fdOut); closeSync(fdErr);
  h.internal('E2E.backend_stop', stopped, { stopped }, stopped ? '' : 'backend did not stop');
  const lab = h.docker; void lab;
  h.docker('E2E.redis_rm', ['rm', '-f', '-v', RNAME]);
  const files = [...readdirSync(h.stageDir).map((f) => join(h.stageDir, f)), outLog, errLog, h.manifestPath, h.comparePath].filter((f) => { try { readFileSync(f); return true; } catch { return false; } });
  const leaked = []; for (const f of files) { const text = readFileSync(f, 'utf8'); for (const s of secrets) if (s !== '' && text.includes(s)) leaked.push(f.split(/[\\/]/).pop()); }
  h.internal('E2E.secrets_scan', leaked.length === 0, { files_scanned: files.length, secrets_checked: secrets.filter(Boolean).length, files_containing_a_secret: leaked }, leaked.length === 0 ? '' : 'a secret value appears in the evidence');
  return { volumesBefore };
}
