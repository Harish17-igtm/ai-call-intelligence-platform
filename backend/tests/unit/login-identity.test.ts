/**
 * Unit tests for the PostgreSQL login identity check (src/database/login-identity.ts, G3).
 *
 * The evaluator is a pure function, tested with fabricated catalog rows. checkLoginIdentity() is
 * tested with a fake client. No database, network or environment access.
 *
 * These tests do NOT prove that the statement runs correctly on PostgreSQL. Runtime
 * verification on the scratch database is still pending.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  APP_LOGIN_EXPECTATION,
  IDENTITY_COLUMNS,
  IDENTITY_FLAGS,
  IDENTITY_QUERY_TIMEOUT_MS,
  LOGIN_IDENTITY_SQL,
  PLATFORM_LOGIN_EXPECTATION,
  checkLoginIdentity,
  evaluateLoginIdentity,
} from '../../src/database/login-identity.js';
import type { IdentityQueryConfig } from '../../src/database/login-identity.js';

const APP_USER = 'fake_app_user';
const PLATFORM_USER = 'fake_platform_user';

/** A correctly configured application login, as the identity statement would report it. */
const GOOD_APP_ROW: Readonly<Record<string, unknown>> = {
  session_user_name: APP_USER,
  current_user_is_session_user: true,
  can_login: true,
  superuser: false,
  bypassrls: false,
  createrole: false,
  createdb: false,
  replication: false,
  app_group_exists: true,
  platform_group_exists: true,
  inherits_app_group: true,
  member_of_app_group: true,
  inherits_platform_group: false,
  member_of_platform_group: false,
  reaches_privileged_role: false,
  holds_admin_option: false,
  owns_database: false,
  owns_schema: false,
  owns_relation: false,
  owns_function: false,
  lookup_function_exists: true,
  can_execute_lookup: true,
  can_grant_lookup: false,
  has_direct_grants: false,
  can_create_objects: false,
  can_delete: false,
  can_truncate: false,
};

/** A correctly configured platform login (DELETE on role_permissions is granted by 012). */
const GOOD_PLATFORM_ROW: Readonly<Record<string, unknown>> = {
  ...GOOD_APP_ROW,
  session_user_name: PLATFORM_USER,
  bypassrls: true,
  inherits_app_group: false,
  member_of_app_group: false,
  inherits_platform_group: true,
  member_of_platform_group: true,
  can_execute_lookup: false,
  can_delete: true,
};

const app = (changes: Record<string, unknown>): string[] =>
  evaluateLoginIdentity([{ ...GOOD_APP_ROW, ...changes }], APP_USER, APP_LOGIN_EXPECTATION);

const platform = (changes: Record<string, unknown>): string[] =>
  evaluateLoginIdentity([{ ...GOOD_PLATFORM_ROW, ...changes }], PLATFORM_USER, PLATFORM_LOGIN_EXPECTATION);

describe('G3: application login', () => {
  it('accepts a correctly configured application login', () => {
    expect(app({})).toEqual([]);
  });

  it.each([
    ['SUPERUSER', 'superuser'],
    ['BYPASSRLS', 'bypassrls'],
    ['CREATEROLE', 'createrole'],
    ['CREATEDB', 'createdb'],
    ['REPLICATION', 'replication'],
  ])('rejects %s', (_label, column) => {
    expect(app({ [column]: true })).toEqual([column]);
  });

  it('rejects a login without inherited ai_call_app membership', () => {
    expect(app({ inherits_app_group: false, member_of_app_group: false })).toEqual(['inherits_app_group']);
  });

  it('rejects a membership in ai_call_app that does not inherit its privileges', () => {
    expect(app({ inherits_app_group: false, member_of_app_group: true })).toEqual(['inherits_app_group']);
  });

  it('rejects membership in ai_call_platform, by any path', () => {
    expect(app({ member_of_platform_group: true })).toEqual(['member_of_platform_group']);
    expect(app({ member_of_platform_group: true, inherits_platform_group: true })).toEqual(['member_of_platform_group']);
  });

  it('rejects a membership path to a privileged role (SET ROLE or inheritance)', () => {
    expect(app({ reaches_privileged_role: true })).toEqual(['reaches_privileged_role']);
  });

  it('rejects any ADMIN option held by the login or a role it belongs to', () => {
    expect(app({ holds_admin_option: true })).toEqual(['holds_admin_option']);
  });

  it.each(['owns_database', 'owns_schema', 'owns_relation', 'owns_function'])('rejects ownership: %s', (column) => {
    expect(app({ [column]: true })).toEqual([column]);
  });

  it('rejects a login that cannot run the approved lookup function', () => {
    expect(app({ can_execute_lookup: false })).toEqual(['can_execute_lookup']);
  });

  it('rejects a missing lookup function', () => {
    expect(app({ lookup_function_exists: false, can_execute_lookup: null, can_grant_lookup: null })).toEqual([
      'lookup_function_exists',
      'can_execute_lookup',
      'can_grant_lookup',
    ]);
  });

  it.each(['can_grant_lookup', 'has_direct_grants', 'can_create_objects', 'can_delete', 'can_truncate'])(
    'rejects an unexpected privilege: %s',
    (column) => {
      expect(app({ [column]: true })).toEqual([column]);
    },
  );

  it('rejects a session user other than the configured login', () => {
    expect(evaluateLoginIdentity([GOOD_APP_ROW], 'another_fake_login', APP_LOGIN_EXPECTATION)).toEqual([
      'session_user_mismatch',
    ]);
    expect(app({ session_user_name: 'FAKE_APP_USER' })).toEqual(['session_user_mismatch']); // exact, case-sensitive
  });

  it('rejects current_user different from session_user', () => {
    expect(app({ current_user_is_session_user: false })).toEqual(['current_user_is_session_user']);
  });

  it('rejects missing group roles, and treats unknown (null) answers as failures', () => {
    expect(app({ app_group_exists: false, inherits_app_group: null, member_of_app_group: null })).toEqual([
      'app_group_exists',
      'inherits_app_group',
    ]);
    expect(app({ platform_group_exists: false, member_of_platform_group: null, inherits_platform_group: null })).toEqual([
      'platform_group_exists',
      'member_of_platform_group',
    ]);
    expect(app({ owns_relation: null })).toEqual(['owns_relation']);
  });

  it('reports every failed check, not only the first', () => {
    expect(app({ superuser: true, bypassrls: true, owns_database: true })).toEqual(['superuser', 'bypassrls', 'owns_database']);
  });
});

describe('G3: platform login (private pool; evaluated independently)', () => {
  it('accepts a correctly configured platform login', () => {
    expect(platform({})).toEqual([]);
  });

  it('requires BYPASSRLS on the login itself', () => {
    expect(platform({ bypassrls: false })).toEqual(['bypassrls']);
  });

  it('requires inherited ai_call_platform membership', () => {
    expect(platform({ inherits_platform_group: false })).toEqual(['inherits_platform_group']);
  });

  it('rejects membership in ai_call_app', () => {
    expect(platform({ member_of_app_group: true, inherits_app_group: true })).toEqual(['member_of_app_group']);
  });

  it('rejects EXECUTE on the tenant login lookup function', () => {
    expect(platform({ can_execute_lookup: true })).toEqual(['can_execute_lookup']);
  });

  it.each(['superuser', 'createrole', 'createdb', 'replication', 'reaches_privileged_role', 'holds_admin_option'])(
    'rejects %s',
    (column) => {
      expect(platform({ [column]: true })).toEqual([column]);
    },
  );

  it.each(['owns_database', 'owns_schema', 'owns_relation', 'owns_function', 'has_direct_grants', 'can_truncate'])(
    'rejects %s',
    (column) => {
      expect(platform({ [column]: true })).toEqual([column]);
    },
  );

  it('does not accept the application identity, and the application expectation does not accept the platform identity', () => {
    expect(evaluateLoginIdentity([GOOD_APP_ROW], APP_USER, PLATFORM_LOGIN_EXPECTATION)).toEqual([
      'bypassrls',
      'member_of_app_group',
      'inherits_platform_group',
      'can_execute_lookup',
    ]);
    expect(evaluateLoginIdentity([GOOD_PLATFORM_ROW], PLATFORM_USER, APP_LOGIN_EXPECTATION)).toEqual([
      'bypassrls',
      'inherits_app_group',
      'member_of_platform_group',
      'can_execute_lookup',
      'can_delete',
    ]);
  });
});

describe('G3: malformed catalog responses fail closed', () => {
  const { session_user_name: _ignored, ...withoutUser } = GOOD_APP_ROW;

  it.each<[string, unknown]>([
    ['no rows', []],
    ['two rows', [GOOD_APP_ROW, GOOD_APP_ROW]],
    ['not an array', GOOD_APP_ROW],
    ['undefined', undefined],
    ['a null row', [null]],
    ['an array row', [[true]]],
    ['a missing column', [withoutUser]],
    ['an extra column', [{ ...GOOD_APP_ROW, password: 'FAKE' }]],
    ['a text flag', [{ ...GOOD_APP_ROW, superuser: 'false' }]],
    ['a numeric flag', [{ ...GOOD_APP_ROW, bypassrls: 0 }]],
    ['a non-text session user', [{ ...GOOD_APP_ROW, session_user_name: 42 }]],
  ])('%s', (_label, rows) => {
    expect(evaluateLoginIdentity(rows, APP_USER, APP_LOGIN_EXPECTATION)).toEqual(['malformed_response']);
  });
});

describe('G3: running the check', () => {
  const clientReturning = (result: Promise<unknown>) => ({
    query: vi.fn((_config: IdentityQueryConfig): Promise<unknown> => result),
  });

  it('sends only the fixed statement, with a bounded client-side timeout and no values', async () => {
    const client = clientReturning(Promise.resolve({ rows: [GOOD_APP_ROW] }));

    await expect(checkLoginIdentity(client, APP_USER, APP_LOGIN_EXPECTATION)).resolves.toEqual([]);

    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.query).toHaveBeenCalledWith({ text: LOGIN_IDENTITY_SQL, query_timeout: IDENTITY_QUERY_TIMEOUT_MS });
    expect(IDENTITY_QUERY_TIMEOUT_MS).toBe(5_000);
  });

  it('fails closed on a query timeout', async () => {
    const client = clientReturning(Promise.reject(new Error('Query read timeout')));

    await expect(checkLoginIdentity(client, APP_USER, APP_LOGIN_EXPECTATION)).resolves.toEqual(['query_timeout']);
  });

  it('fails closed on a database error, without returning any of its details', async () => {
    const databaseError = Object.assign(new Error('permission denied for table pg_authid; role fake_app_user'), {
      code: '42501',
    });
    const client = clientReturning(Promise.reject(databaseError));

    const failures = await checkLoginIdentity(client, APP_USER, APP_LOGIN_EXPECTATION);

    expect(failures).toEqual(['query_failed']);
    expect(JSON.stringify(failures)).not.toContain('fake_app_user');
  });

  it('fails closed on a result that is not a query result', async () => {
    for (const result of [undefined, null, 'rows', { rows: 'not-an-array' }, {}]) {
      const client = clientReturning(Promise.resolve(result));
      await expect(checkLoginIdentity(client, APP_USER, APP_LOGIN_EXPECTATION)).resolves.toEqual(['malformed_response']);
    }
  });

  it('returns only fixed codes, never the role names it saw', async () => {
    const client = clientReturning(
      Promise.resolve({ rows: [{ ...GOOD_APP_ROW, session_user_name: 'leaked_fake_role_name', superuser: true }] }),
    );

    const failures = await checkLoginIdentity(client, APP_USER, APP_LOGIN_EXPECTATION);

    expect(failures).toEqual(['session_user_mismatch', 'superuser']);
    expect(JSON.stringify(failures)).not.toContain('leaked_fake_role_name');
  });
});

describe('G3: the identity statement', () => {
  it('has no parameters and no environment values, and reads the session identity', () => {
    expect(LOGIN_IDENTITY_SQL).not.toMatch(/\$\d/);
    for (const value of [APP_USER, PLATFORM_USER, 'password', 'FAKE']) {
      expect(LOGIN_IDENTITY_SQL).not.toContain(value);
    }
    expect(LOGIN_IDENTITY_SQL).toContain('WHERE r.rolname = session_user');
    expect(LOGIN_IDENTITY_SQL).toContain('current_user = session_user AS current_user_is_session_user');
    expect(LOGIN_IDENTITY_SQL).toContain("pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)')");
  });

  it('resolves roles to OIDs and checks membership, ownership and privileges through PostgreSQL functions', () => {
    expect(LOGIN_IDENTITY_SQL).toContain("pg_catalog.to_regrole('ai_call_app')");
    expect(LOGIN_IDENTITY_SQL).toContain("pg_catalog.to_regrole('ai_call_platform')");
    expect(LOGIN_IDENTITY_SQL).toContain("pg_catalog.pg_has_role(l.oid, t.app_group, 'USAGE')");
    expect(LOGIN_IDENTITY_SQL).toContain('pg_catalog.pg_auth_members');
    expect(LOGIN_IDENTITY_SQL).toContain("pg_catalog.has_function_privilege(l.oid, t.lookup_function, 'EXECUTE')");
    expect(LOGIN_IDENTITY_SQL).toContain('pg_catalog.aclexplode');
  });

  it('returns exactly the columns the evaluator expects', () => {
    for (const column of IDENTITY_COLUMNS) {
      expect(LOGIN_IDENTITY_SQL).toContain(` AS ${column}`);
    }
    expect(IDENTITY_COLUMNS).toHaveLength(IDENTITY_FLAGS.length + 1);
    expect(Object.keys(GOOD_APP_ROW).sort()).toEqual([...IDENTITY_COLUMNS].sort());
  });

  it('defines independent, frozen expectations for the two pools', () => {
    expect(Object.isFrozen(APP_LOGIN_EXPECTATION)).toBe(true);
    expect(Object.isFrozen(APP_LOGIN_EXPECTATION.flags)).toBe(true);
    expect(Object.isFrozen(PLATFORM_LOGIN_EXPECTATION.flags)).toBe(true);
    expect(APP_LOGIN_EXPECTATION.flags.bypassrls).toBe(false);
    expect(PLATFORM_LOGIN_EXPECTATION.flags.bypassrls).toBe(true);
    expect(PLATFORM_LOGIN_EXPECTATION.flags.can_delete).toBeUndefined();
  });
});
