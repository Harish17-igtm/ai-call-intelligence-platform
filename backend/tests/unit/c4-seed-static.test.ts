/**
 * Static checks of the C4 SQL files (no database is used):
 *   database/seeds/c4_initial_data.sql     - the one-transaction C4 seed (run once with approval B1)
 *   database/seeds/c4_verify_readonly.sql  - the read-only verification
 *
 * Proves, before anything runs against a database, that:
 *   - both files contain exactly the owner-approved C4 Phase 2 catalogue (38 permissions with
 *     their approved texts, 42 role-permission mappings) and the 4 D1 role definitions;
 *   - the seed inserts only into permissions, role_permissions and organizations, and inserts
 *     exactly the approved Rizz Tech row;
 *   - neither file changes schema, privileges, roles, RLS or sessions (no ALTER, GRANT, REVOKE,
 *     DROP, CREATE, DELETE, UPDATE, TRUNCATE, SET ROLE, ...), and only the psql commands
 *     \set, \gset and \echo are used;
 *   - the seed keeps every approved guard (database, login, ownership and privileges of the three
 *     tables it changes, RLS state before and after) and runs in one transaction;
 *   - the verification runs READ ONLY and ends with ROLLBACK;
 *   - both files are plain ASCII (safe for psql on Windows).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SEEDS = path.resolve(BACKEND_ROOT, '..', 'database', 'seeds');
const SEED_TEXT = fs.readFileSync(path.join(SEEDS, 'c4_initial_data.sql'), 'utf8');
const VERIFY_TEXT = fs.readFileSync(path.join(SEEDS, 'c4_verify_readonly.sql'), 'utf8');

// ---------------------------------------------------------------------------
// The owner-approved C4 Phase 2 catalogue (2026-11-24): code, approved text, SRS refs, roles
// ---------------------------------------------------------------------------

const SA = 'SUPER_ADMIN';
const CA = 'COMPANY_ADMIN';
const M = 'MANAGER';
const E = 'EMPLOYEE';

const APPROVED: readonly (readonly [string, string, string, readonly string[]])[] = [
  ['platform.organizations.read', 'View registered organizations', '2.1', [SA]],
  ['platform.organizations.manage', 'Create and manage company accounts', '2.1, 22.1', [SA]],
  ['platform.organizations.status', 'Activate or deactivate organizations', '2.1', [SA]],
  ['platform.subscriptions.manage', 'Manage subscription plans', '2.1, 13', [SA]],
  ['platform.usage.read', 'Monitor system usage', '2.1', [SA]],
  ['platform.ai_limits.manage', 'Manage AI processing limits', '2.1', [SA]],
  ['platform.analytics.read', 'View system-level analytics', '2.1', [SA]],
  ['platform.config.manage', 'Manage platform configurations', '2.1', [SA]],
  ['dashboard.company.read', 'Access the company dashboard', '2.2, 10', [CA]],
  ['departments.manage', 'Create and manage departments', '2.2, 15', [CA]],
  ['employees.read.all', 'View all employees', '2.2', [CA]],
  ['employees.create', 'Add employees and their logins', '2.2, 22.1', [CA]],
  ['employees.update', 'Edit employees, including deactivation', '2.2', [CA]],
  ['employees.assign_manager', 'Assign reporting managers', '2.2', [CA]],
  ['recordings.read.all', 'View and play company recordings', '2.2, 4.3', [CA]],
  ['analysis.read.all', 'View AI analysis reports', '2.2, 10, 11', [CA]],
  ['performance.compare', 'Compare employee performance', '2.2, 9, 10', [CA]],
  ['reports.export', 'Export reports (PDF, Excel, CSV)', '2.2, 11, 22.11', [CA]],
  ['evaluation.criteria.manage', 'Configure evaluation criteria', '2.2, 6, 15', [CA]],
  ['retention.manage', 'Manage retention policies', '2.2, 15, 18', [CA]],
  ['organization.settings.read', 'View organization settings', '15', [CA]],
  ['organization.settings.update', 'Update company profile and preferences', '15', [CA]],
  ['organization.access.manage', 'Configure employee, download and report access', '15', [CA]],
  ['employees.read.team', 'View assigned team members', '2.3', [M]],
  ['recordings.read.team', 'Access team recordings', '2.3, 3', [M]],
  ['analysis.read.team', "Review the team's AI analysis", '2.3', [M]],
  ['performance.read.team', 'Monitor team performance', '2.3', [M]],
  ['feedback.create', 'Provide feedback', '2.3', [M]],
  ['training.identify', 'Identify training requirements', '2.3', [M]],
  ['reports.generate.team', 'Generate team reports on screen', '2.3, 11', [M]],
  ['recordings.upload', 'Upload recordings with a customer reference', '2.4, 3, 4.1', [E]],
  ['recordings.read.own', 'View personal upload history', '2.4', [E]],
  ['analysis.read.own', 'Own AI reports, if company policy allows', '2.4', [E]],
  ['performance.read.own', 'Own performance statistics', '2.4, 9', [E]],
  ['recommendations.read.own', 'Track improvement recommendations', '2.4', [E]],
  ['auth.session', 'Sign in and view own profile', '2.4, 3', [CA, M, E]],
  ['notifications.read.own', 'View own notifications', '14', [CA, M, E]],
  ['recordings.download', 'Download authorized company recordings', '4.3, 15', [CA]],
];

const APPROVED_ROLES: readonly (readonly [string, string, string])[] = [
  ['SUPER_ADMIN', 'Super Admin', 'Manages the whole platform (SRS 2.1)'],
  ['COMPANY_ADMIN', 'Company Admin / CEO', 'Manages one organization (SRS 2.2)'],
  ['MANAGER', 'Manager / Team Leader', 'Manages assigned team members (SRS 2.3)'],
  ['EMPLOYEE', 'Telecaller / Employee', 'Uploads recordings and views own results (SRS 2.4)'],
];

const expectedPermissions = APPROVED.map(([code, name, srs]) => `${code} | ${name} | SRS ${srs}`).sort();
const expectedMappings = APPROVED.flatMap(([code, , , roles]) => roles.map((role) => `${role} | ${code}`)).sort();
const expectedRoles = APPROVED_ROLES.map((role) => role.join(' | ')).sort();

// ---------------------------------------------------------------------------
// Small SQL text helpers (the files are plain SQL written for this purpose)
// ---------------------------------------------------------------------------

/** Removes -- comments that start outside a single-quoted string. */
function stripComments(sql: string): string {
  return sql
    .split('\n')
    .map((line) => {
      let quoted = false;
      for (let index = 0; index < line.length; index += 1) {
        const character = line[index];
        if (character === "'") {
          quoted = !quoted;
        } else if (!quoted && character === '-' && line[index + 1] === '-') {
          return line.slice(0, index);
        }
      }
      return line;
    })
    .join('\n');
}

/** Replaces every single-quoted string literal (with '' escapes) by ''. */
const withoutStrings = (sql: string): string => sql.replace(/'(?:[^']|'')*'/g, "''");

const unescape = (value: string): string => value.replace(/''/g, "'");

function section(sql: string, start: string, end: string): string {
  const from = sql.indexOf(start);
  expect(from, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const to = sql.indexOf(end, from + start.length);
  expect(to, `missing after ${start}: ${end}`).toBeGreaterThan(from);
  return sql.slice(from, to);
}

const STRING = "'((?:[^']|'')*)'";
const tuples3 = (text: string): string[] =>
  [...text.matchAll(new RegExp(`\\(\\s*${STRING}\\s*,\\s*${STRING}\\s*,\\s*${STRING}\\s*\\)`, 'g'))]
    .map((match) => [match[1], match[2], match[3]].map((value) => unescape(value ?? '')).join(' | '))
    .sort();
const tuples2 = (text: string): string[] =>
  [...text.matchAll(new RegExp(`\\(\\s*${STRING}\\s*,\\s*${STRING}\\s*\\)`, 'g'))]
    .map((match) => [match[1], match[2]].map((value) => unescape(value ?? '')).join(' | '))
    .sort();

const SEED = stripComments(SEED_TEXT);
const VERIFY = stripComments(VERIFY_TEXT);

const FORBIDDEN = [
  /\bALTER\b/i,
  /\bGRANT\b/i,
  /\bREVOKE\b/i,
  /\bDROP\b/i,
  /\bCREATE\b/i,
  /\bDELETE\b/i,
  /\bUPDATE\b/i,
  /\bTRUNCATE\b/i,
  /\bCOPY\b/i,
  /\bVACUUM\b/i,
  /\bREINDEX\b/i,
  /\bCLUSTER\b/i,
  /\bSET\s+ROLE\b/i,
  /\bRESET\s+ROLE\b/i,
  /\bSESSION\s+AUTHORIZATION\b/i,
  /\bSECURITY\s+DEFINER\b/i,
  /\bDISABLE\b/i,
  /\bNO\s+FORCE\b/i,
];

function forbiddenFindings(sql: string): string[] {
  const code = withoutStrings(sql);
  return FORBIDDEN.filter((pattern) => pattern.test(code)).map(String);
}

const metaCommands = (sql: string): string[] =>
  [...withoutStrings(sql).matchAll(/\\([a-z!]+)/gi)].map((match) => (match[1] ?? '').toLowerCase());

const isAscii = (text: string): boolean => [...text].every((character) => /[\t\n\r -~]/.test(character));

// ---------------------------------------------------------------------------
// The seed
// ---------------------------------------------------------------------------

describe('database/seeds/c4_initial_data.sql', () => {
  it('the approved catalogue itself has 38 distinct codes and 42 mappings (8 / 18 / 9 / 7)', () => {
    expect(new Set(APPROVED.map(([code]) => code)).size).toBe(38);
    expect(expectedMappings).toHaveLength(42);
    const perRole = (role: string): number => expectedMappings.filter((mapping) => mapping.startsWith(`${role} |`)).length;
    expect([perRole(SA), perRole(CA), perRole(M), perRole(E)]).toEqual([8, 18, 9, 7]);
  });

  it('inserts exactly the 38 approved permissions (code, approved text, SRS references)', () => {
    const insert = section(SEED, 'INSERT INTO public.permissions (permission_code, permission_name, description)', ';\n');
    expect(tuples3(insert)).toEqual(expectedPermissions);
  });

  it('inserts exactly the 42 approved role-permission mappings, joined by codes', () => {
    const insert = section(SEED, 'INSERT INTO public.role_permissions (role_id, permission_id)', ';\n');
    expect(tuples2(insert)).toEqual(expectedMappings);
    expect(insert).toContain('JOIN public.roles r ON r.role_code = m.role_code');
    expect(insert).toContain('JOIN public.permissions p ON p.permission_code = m.permission_code');
  });

  it('checks the 4 D1 role definitions exactly (code, name, description) and changes no role', () => {
    const d1 = section(SEED, 'DO $d1$', '$d1$;');
    expect(tuples3(d1)).toEqual(expectedRoles);
    expect(d1).toContain('d1.description IS NOT DISTINCT FROM r.description');
    expect(d1).toContain('IF v_total <> 4 OR v_matching <> 4 THEN');
  });

  it('inserts only into permissions, role_permissions and organizations, and only the approved Rizz Tech row', () => {
    const targets = [...SEED.matchAll(/INSERT\s+INTO\s+([a-z_.]+)/gi)].map((match) => match[1]);
    expect(targets).toEqual(['public.permissions', 'public.role_permissions', 'public.organizations']);
    const organization = section(SEED, 'INSERT INTO public.organizations', ';\n');
    expect(organization.replace(/\s+/g, ' ').trim()).toBe(
      "INSERT INTO public.organizations (organization_id, company_name, organization_code, status) " +
        "VALUES ('h2h001', 'Rizz Tech', 'h2h2026', 'active')",
    );
  });

  it('never changes schema, privileges, roles, RLS or the session', () => {
    expect(forbiddenFindings(SEED)).toEqual([]);
  });

  it('uses only the psql commands \\set, \\gset and \\echo', () => {
    expect(new Set(metaCommands(SEED))).toEqual(new Set(['set', 'gset', 'echo']));
    expect(SEED).toContain('\\set ON_ERROR_STOP on');
  });

  it('runs in exactly one transaction: one BEGIN, one COMMIT, no other transaction control', () => {
    const code = withoutStrings(SEED);
    expect(code.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(code.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(code).not.toMatch(/\b(ROLLBACK|SAVEPOINT|START\s+TRANSACTION)\b/i);
    expect(code.indexOf('BEGIN;')).toBeLessThan(code.indexOf('DO $guard$'));
    expect(code.lastIndexOf('COMMIT;')).toBeGreaterThan(code.lastIndexOf('DO $post$'));
  });

  it('keeps every approved guard: database, exact login, no SET ROLE, no superuser or BYPASSRLS', () => {
    const guard = section(SEED, 'DO $guard$', '$guard$;');
    expect(guard).toContain("pg_catalog.current_database() <> 'ai_call_m1_scratch'");
    expect(guard).toContain("session_user::text <> 'm1s_migrator' OR current_user::text <> session_user::text");
    expect(guard).toContain('r.rolsuper OR r.rolbypassrls');
  });

  it('checks ownership of all three changed tables, and each privilege separately (correction 2)', () => {
    const guard = section(SEED, 'DO $guard$', '$guard$;');
    expect(guard).toContain(
      "c.oid IN ('public.permissions'::regclass, 'public.role_permissions'::regclass, 'public.organizations'::regclass)",
    );
    expect(guard).toContain('AND c.relowner = v_me) <> 3');
    for (const [table, privilege] of [
      ['public.permissions', 'INSERT'],
      ['public.permissions', 'SELECT'],
      ['public.role_permissions', 'INSERT'],
      ['public.role_permissions', 'SELECT'],
      ['public.organizations', 'INSERT'],
      ['public.organizations', 'SELECT'],
      ['public.roles', 'SELECT'],
    ]) {
      expect(guard).toContain(`pg_catalog.has_table_privilege(v_me, '${table}', '${privilege}')`);
    }
    expect(guard).not.toMatch(/has_table_privilege\([^)]*'[A-Z]+\s*,/); // never a comma list (= "any of")
  });

  it('reads the organizations RLS state before the inserts and checks it again before COMMIT (correction 1)', () => {
    const guard = section(SEED, 'DO $guard$', '$guard$;');
    const post = section(SEED, 'DO $post$', '$post$;');
    for (const block of [guard, post]) {
      expect(block).toContain('c.relrowsecurity AND c.relforcerowsecurity');
      expect(block).toContain("p.polname IN ('organizations_tenant_guard', 'organizations_tenant_access')) <> 2");
    }
    expect(post).toContain("c.oid = 'public.permissions'::regclass)");
    expect(post).toContain("c.oid = 'public.role_permissions'::regclass)");
  });

  it('sets the tenant transaction-locally before the repeat check, and refuses a second run', () => {
    const code = withoutStrings(SEED);
    expect(SEED).toContain("SELECT pg_catalog.set_config('app.current_organization_id', 'h2h001', true) AS c4_tenant \\gset");
    expect(SEED.indexOf("set_config('app.current_organization_id', 'h2h001', true)")).toBeLessThan(SEED.indexOf('DO $repeat$'));
    const repeat = section(SEED, 'DO $repeat$', '$repeat$;');
    expect(repeat).toContain('EXISTS (SELECT 1 FROM public.permissions)');
    expect(repeat).toContain('EXISTS (SELECT 1 FROM public.role_permissions)');
    expect(repeat).toContain("EXISTS (SELECT 1 FROM public.organizations WHERE organization_id = 'h2h001')");
    expect(code.indexOf('DO $repeat$')).toBeLessThan(code.indexOf('INSERT INTO public.permissions'));
  });

  it('post-checks 38 / 42, the per-role counts and the exact organization row before COMMIT', () => {
    const post = section(SEED, 'DO $post$', '$post$;');
    expect(post).toContain('FROM public.permissions) <> 38');
    expect(post).toContain('FROM public.role_permissions) <> 42');
    expect(post).toContain("'COMPANY_ADMIN=18,EMPLOYEE=7,MANAGER=9,SUPER_ADMIN=8'");
    expect(post).toContain('contact_person IS NULL AND phone IS NULL AND email IS NULL');
  });

  it('is plain ASCII', () => {
    expect(isAscii(SEED_TEXT)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The read-only verification
// ---------------------------------------------------------------------------

describe('database/seeds/c4_verify_readonly.sql', () => {
  it('runs READ ONLY as m1s_app on the scratch database and ends with ROLLBACK, never COMMIT', () => {
    const code = withoutStrings(VERIFY);
    expect(VERIFY).toContain('BEGIN TRANSACTION READ ONLY;');
    expect(VERIFY.trimEnd().endsWith('ROLLBACK;')).toBe(true);
    expect(code).not.toMatch(/\bCOMMIT\b/i);
    expect(VERIFY).toContain("session_user::text <> 'm1s_app'");
    expect(VERIFY).toContain("pg_catalog.current_database() <> 'ai_call_m1_scratch'");
  });

  it('writes nothing and changes nothing', () => {
    expect(forbiddenFindings(VERIFY)).toEqual([]);
    expect(withoutStrings(VERIFY)).not.toMatch(/\bINSERT\b/i);
    expect(new Set(metaCommands(VERIFY))).toEqual(new Set(['set', 'gset', 'echo']));
  });

  it('compares against exactly the same approved permissions, mappings and roles as the seed', () => {
    expect(tuples3(section(VERIFY, 'approved_permissions(', 'approved_mappings('))).toEqual(expectedPermissions);
    expect(tuples2(section(VERIFY, 'approved_mappings(', 'actual_mappings AS'))).toEqual(expectedMappings);
    expect(tuples3(section(VERIFY, 'approved_roles(', 'approved_permissions('))).toEqual(expectedRoles);
  });

  it('never selects a password hash, email or phone value for display', () => {
    const selectList = section(VERIFY, 'SELECT id, result, item FROM checks', ';');
    expect(selectList).toBe('SELECT id, result, item FROM checks ORDER BY id');
    expect(VERIFY).toContain("LIKE '$argon2id$v=19$m=19456,t=2,p=1$%'");
  });

  it('is plain ASCII', () => {
    expect(isAscii(VERIFY_TEXT)).toBe(true);
  });
});
