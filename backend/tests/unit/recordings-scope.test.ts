/**
 * Unit tests for src/modules/recordings/recordings-scope.ts (Day 4): the ONE visibility rule shared by
 * the history, detail, playback and dashboard. Checks the SQL text only; the real semantics are
 * verified against PostgreSQL in the opt-in Day 4 integration test. No database, network or .env access.
 */
import { describe, expect, it } from 'vitest';
import { TEAM_EMPLOYEE_IDS_SQL, scopeOf, visibilitySql } from '../../src/modules/recordings/recordings-scope.js';

describe('scopeOf', () => {
  it('maps each tenant role to its scope', () => {
    expect(scopeOf('EMPLOYEE')).toBe('own');
    expect(scopeOf('MANAGER')).toBe('team');
    expect(scopeOf('COMPANY_ADMIN')).toBe('organization');
  });

  it('fails closed for anything else', () => {
    for (const role of ['SUPER_ADMIN', '', 'employee', undefined, null]) {
      expect(() => scopeOf(role as never)).toThrow(TypeError);
      expect(() => visibilitySql(role as never)).toThrow(TypeError);
    }
  });
});

describe('visibilitySql', () => {
  it('employee: only recordings the caller uploaded', () => {
    expect(visibilitySql('EMPLOYEE')).toBe('r.uploaded_by_user_id = $2::bigint');
  });

  it('manager: only the direct reports of the caller\'s own employee record, in the same organization', () => {
    const sql = visibilitySql('MANAGER');
    expect(sql).toBe(`r.employee_id IN (${TEAM_EMPLOYEE_IDS_SQL})`);
    expect(TEAM_EMPLOYEE_IDS_SQL).toContain('t.manager_employee_id = (SELECT m.employee_id');
    expect(TEAM_EMPLOYEE_IDS_SQL).toContain('m.user_id = $2::bigint');
    // Both the team members and the manager's own record are limited to the organization.
    expect(TEAM_EMPLOYEE_IDS_SQL.match(/organization_id = \$1/g)).toHaveLength(2);
    // Direct reports only: no recursion and no employment-status filter (inactive staff included).
    expect(TEAM_EMPLOYEE_IDS_SQL).not.toMatch(/RECURSIVE|employment_status/i);
  });

  it('company admin: the whole organization, still referencing $2 so the parameter can be typed', () => {
    expect(visibilitySql('COMPANY_ADMIN')).toBe('$2::bigint IS NOT NULL');
  });

  it('never contains a value: only $1 and $2 placeholders and fixed text', () => {
    for (const role of ['EMPLOYEE', 'MANAGER', 'COMPANY_ADMIN'] as const) {
      const sql = visibilitySql(role);
      expect(sql).not.toMatch(/'/);
      expect([...sql.matchAll(/\$(\d+)/g)].every((match) => match[1] === '1' || match[1] === '2')).toBe(true);
    }
  });
});
