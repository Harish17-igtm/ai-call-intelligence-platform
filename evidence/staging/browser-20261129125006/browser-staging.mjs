// Real-browser acceptance of the STAGING stack (http://localhost:3010 -> API http://localhost:4010). Credentials are read from the protected folder inside this
// process only and are never returned or printed.
import { readFileSync } from 'node:fs';

const SHOT = 'C:/Users/HARISH~1/AppData/Local/Temp/claude/294133b0b87d6e52/1d5bde2c-c83d-42f8-b105-bf83fdc8f904/scratchpad';
const text = readFileSync('C:/ai-call-staging/secrets/credentials.txt', 'utf8');
const SUPER = { id: /login:\s*(\S+)/.exec(text)[1], pw: /password:\s*(\S+)/.exec(text)[1] };
const t = text.slice(text.indexOf('DEMO TENANT ADMIN'));
const TENANT = { org: /organization code:\s*(\S+)/.exec(t)[1], id: /login:\s*(\S+)/.exec(t)[1], pw: /password:\s*(\S+)/.exec(t)[1] };

export default async function run(page, ui) {
  const results = [];
  try {
    return await body(page, ui, results);
  } catch (e) {
    return { error: String(e.message).slice(0, 300), results };
  }
}

async function body(page, ui, results) {
  const check = (id, title, ok, detail = '') => results.push({ id, title, ok: Boolean(ok), detail });
  const platformCalls = []; const failedCalls = [];
  page.on('request', (r) => { if (r.url().includes('/api/platform')) platformCalls.push({ method: r.method(), path: new URL(r.url()).pathname, phase: currentPhase }); });
  page.on('response', (r) => { if (r.status() >= 400 && r.url().includes(':4010')) failedCalls.push({ status: r.status(), path: new URL(r.url()).pathname, phase: currentPhase }); });
  let currentPhase = 'super-admin';
  const bodyText = async () => (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  const signIn = async (org, id, pw) => {
    await page.goto('http://localhost:3010/login');
    await page.getByRole('textbox', { name: /Organization code/ }).fill(org);
    await page.getByRole('textbox', { name: /Employee ID or email/ }).fill(id);
    await page.getByRole('textbox', { name: 'Password' }).fill(pw);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };

  // ---- A. Super Admin signs in on the ONE login page (empty organization code) ------------------------------------------------
  await signIn('', SUPER.id, SUPER.pw);
  await page.waitForURL('**/dashboard', { timeout: 20000 });
  await page.getByText('Platform Dashboard').first().waitFor({ timeout: 20000 });
  await page.getByText('Total organizations').first().waitFor({ timeout: 20000 });
  check('B01', 'Super Admin login (empty organization code) lands on /dashboard with the Platform Dashboard', true);
  const dash = await bodyText();
  check('B02', 'the dashboard shows live platform figures and the platform activity panel', /Total organizations/i.test(dash) && /Recent platform activity/i.test(dash) && !/Something went wrong|could not be reached/i.test(dash));
  await page.screenshot({ path: `${SHOT}/staging-dashboard.png`, fullPage: true });
  const nav = (await page.getByRole('navigation', { name: 'Main navigation' }).innerText()).split('\n').map((s) => s.trim()).filter(Boolean);
  check('B03', 'the sidebar shows the Super Admin menu (no mock Organizations item, "Organization Management" present)', nav.includes('Organization Management') && !nav.includes('Organizations') && nav.includes('Platform Settings'), nav.join(' | '));

  // ---- each of the eight pages through the sidebar (client-side navigation keeps the in-memory session) --------------------------
  const pages = [
    ['Company Accounts', /Company Accounts/, /Organization|Staging Demo Company/],
    ['Subscription Plans', /Subscription Plans/, /plan|Plans/i],
    ['Organization Usage', /Organization Usage/, /Staging Demo Company|Audio minutes/],
    ['AI Limits', /AI Limits/, /enforced|Not tracked yet|No current subscriptions/],
    ['Analytics', /Platform Analytics/, /Organizations/i],
    ['Audit Logs', /Audit Logs/, /status_changed|No audit entries|Audit/],
    ['Platform Settings', /Platform Settings/, /Tenant isolation/],
    ['Profile', /Profile/, /Super Admin/],
  ];
  for (const [label, headingRe, contentRe] of pages) {
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: label, exact: true }).click();
    await page.getByRole('heading', { name: headingRe }).first().waitFor({ timeout: 20000 });
    await page.waitForFunction(() => !/Loading/.test(document.body.innerText) || true, null, { timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(900);
    const body = await bodyText();
    check(`P-${label}`, `page "${label}" opens, loads without an error state`, headingRe.test(body) && contentRe.test(body) && !/Something went wrong|could not be reached|unexpected response/i.test(body), page.url().replace('http://localhost:3010', ''));
    if (label === 'Company Accounts') await page.screenshot({ path: `${SHOT}/staging-company-accounts.png`, fullPage: true });
  }
  const sa = platformCalls.filter((c) => c.phase === 'super-admin');
  check('B04', 'the pages called the real platform API (overview, organizations, plans, usage, ai-limits, audit-logs, settings)', ['overview', 'organizations', 'subscription-plans', 'usage', 'ai-limits', 'audit-logs', 'settings'].every((p) => sa.some((c) => c.path.includes(p))), [...new Set(sa.map((c) => c.path))].join(' '));

  // ---- B. logout from the Profile page -----------------------------------------------------------------------------------------
  await page.getByRole('button', { name: 'Sign out' }).last().click();
  await page.waitForURL('**/login', { timeout: 15000 });
  check('B05', 'Sign out returns to the login page', /\/login$/.test(page.url()));
  await page.goBack().catch(() => undefined);
  await page.waitForTimeout(1200);
  const afterBack = await bodyText();
  check('B06', 'after sign-out, going back shows no platform data (the in-memory token is gone)', !/Total organizations|Staging Demo Company/i.test(afterBack) && /\/login/.test(page.url()), page.url().replace('http://localhost:3010', ''));
  await page.goto('http://localhost:3010/dashboard');
  await page.waitForURL('**/login', { timeout: 15000 });
  check('B07', 'opening /dashboard without a session redirects to the login page', /\/login$/.test(page.url()));

  // ---- C. a tenant user cannot reach Super Admin pages ---------------------------------------------------------------------------
  currentPhase = 'tenant';
  await signIn(TENANT.org, TENANT.id, TENANT.pw);
  await page.waitForURL('**/dashboard', { timeout: 20000 });
  await page.waitForTimeout(1500);
  const tdash = await bodyText();
  check('C01', 'the tenant company admin lands on a TENANT dashboard (not the Platform Dashboard)', !/Platform Dashboard/.test(tdash) && /Staging Demo Company|Dashboard/.test(tdash), page.url().replace('http://localhost:3010', ''));
  const tnav = (await page.getByRole('navigation', { name: 'Main navigation' }).innerText()).split('\n').map((s) => s.trim()).filter(Boolean);
  check('C02', 'the tenant sidebar has no Super Admin entries', !tnav.some((n) => /Company Accounts|Subscription Plans|Organization Management|Platform Settings|AI Limits|Audit Logs/.test(n)), tnav.join(' | '));
  // A typed URL starts a NEW session (the token lives only in memory), so a tenant session cannot be steered to a Super Admin URL in a real browser: that redirect is covered by the jsdom page tests and the server refusal by the HTTP checks V11.
  const tenantPlatformCalls = platformCalls.filter((c) => c.phase === 'tenant' && !c.path.includes('/api/platform/auth'));
  check('C04', 'NO platform API request was sent by the tenant session (all of its page loads)', tenantPlatformCalls.length === 0, `${tenantPlatformCalls.length} request(s)`);
  await page.screenshot({ path: `${SHOT}/staging-tenant-after-redirect.png` });
  return { results, failedApiResponses: failedCalls, platformApiPathsSeenInSuperAdminPhase: [...new Set(sa.map((c) => `${c.method} ${c.path}`))] };
}
