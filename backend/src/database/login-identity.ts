/**
 * PostgreSQL login identity check (Phase 2, Checkpoint 2.2, G3).
 *
 * The environment only names the database logins; it cannot prove what those roles may do.
 * So every new physical connection runs LOGIN_IDENTITY_SQL once, before pg-pool hands the
 * connection to any caller (the onConnect hook in connection.ts). The single result row is
 * checked against the expectation for that pool. Any failure (a wrong attribute, membership,
 * ownership or privilege, a query error, a timeout, or an unexpected result) rejects the
 * connection: the check fails closed.
 *
 * The statement is fixed:
 * - no parameters and no values from the environment;
 * - no role names except the two group roles created by migration 012 and the predefined
 *   roles listed in it;
 * - it reads only catalogs and privilege functions that any login may use.
 *
 * Roles are resolved to OIDs. pg_has_role() and the has_*_privilege() functions follow every
 * membership path, as PostgreSQL itself does when it checks privileges.
 *
 * This module has no database access of its own: checkLoginIdentity() runs only the fixed
 * statement on the client it is given, and evaluateLoginIdentity() is a pure function.
 *
 * NOT YET VERIFIED against PostgreSQL. The statement follows the PostgreSQL 18 documentation
 * and has been tested only with fabricated rows; runtime verification on the scratch database
 * is pending (M1).
 */

/** Every checked column: true or false, or null when PostgreSQL could not answer it. */
export const IDENTITY_FLAGS = [
  'current_user_is_session_user',
  'can_login',
  'superuser',
  'bypassrls',
  'createrole',
  'createdb',
  'replication',
  'app_group_exists',
  'platform_group_exists',
  'inherits_app_group',
  'member_of_app_group',
  'inherits_platform_group',
  'member_of_platform_group',
  'reaches_privileged_role',
  'holds_admin_option',
  'owns_database',
  'owns_schema',
  'owns_relation',
  'owns_function',
  'lookup_function_exists',
  'can_execute_lookup',
  'can_grant_lookup',
  'has_direct_grants',
  'can_create_objects',
  'can_delete',
  'can_truncate',
] as const;

export type IdentityFlag = (typeof IDENTITY_FLAGS)[number];

/** The exact columns of the result row. */
export const IDENTITY_COLUMNS: readonly string[] = ['session_user_name', ...IDENTITY_FLAGS];

/**
 * Fixed failure codes. A flag name means that column did not have the required value. These are
 * the only details ever logged: never role names, values or database error text.
 */
export type IdentityFailure =
  | IdentityFlag
  | 'session_user_mismatch'
  | 'malformed_response'
  | 'query_failed'
  | 'query_timeout';

/** The required identity of one pool's login. */
export interface LoginExpectation {
  readonly pool: 'app' | 'platform';
  /** The required value of each checked column. A column absent here is not evaluated. */
  readonly flags: Readonly<Partial<Record<IdentityFlag, boolean>>>;
}

/**
 * The identity statement. It returns exactly one row for the authenticated login (session_user).
 *
 * - privileged: roles with SUPERUSER, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION, plus the
 *   built-in roles that give data or server-file access. These are the same five that the M1
 *   cluster inspection treats as dangerous.
 * - reaches_privileged_role: membership by any path (INHERIT or SET) in such a role other than
 *   the login itself.
 * - holds_admin_option: the login, or any role it is a member of, can grant a membership.
 * - owns_*: the database, an application schema, or an object in an application schema is
 *   owned by the login or by a role it is a member of. Application schemas are all schemas
 *   except pg_* and information_schema.
 * - has_direct_grants: a privilege granted to the login itself on an application schema or on
 *   an object in one. Privileges must come only through the group role. A CONNECT grant on the
 *   database is allowed.
 * - can_create_objects / can_delete / can_truncate: the effective privileges, by every path.
 */
export const LOGIN_IDENTITY_SQL = `WITH
login AS (
  SELECT r.oid, r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolreplication
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = session_user
),
target AS (
  SELECT pg_catalog.to_regrole('ai_call_app') AS app_group,
         pg_catalog.to_regrole('ai_call_platform') AS platform_group,
         pg_catalog.to_regprocedure('public.auth_find_login_accounts(text,text)') AS lookup_function
),
privileged AS (
  SELECT r.oid
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication
     OR r.oid IN (
          SELECT pg_catalog.to_regrole(v.name)
          FROM (VALUES ('pg_read_all_data'), ('pg_write_all_data'), ('pg_read_server_files'),
                       ('pg_write_server_files'), ('pg_execute_server_program')) AS v(name)
        )
),
app_schemas AS (
  SELECT n.oid, n.nspowner, n.nspacl
  FROM pg_catalog.pg_namespace AS n
  WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
)
SELECT
  session_user::text AS session_user_name,
  current_user = session_user AS current_user_is_session_user,
  l.rolcanlogin AS can_login,
  l.rolsuper AS superuser,
  l.rolbypassrls AS bypassrls,
  l.rolcreaterole AS createrole,
  l.rolcreatedb AS createdb,
  l.rolreplication AS replication,
  t.app_group IS NOT NULL AS app_group_exists,
  t.platform_group IS NOT NULL AS platform_group_exists,
  pg_catalog.pg_has_role(l.oid, t.app_group, 'USAGE') AS inherits_app_group,
  pg_catalog.pg_has_role(l.oid, t.app_group, 'MEMBER') AS member_of_app_group,
  pg_catalog.pg_has_role(l.oid, t.platform_group, 'USAGE') AS inherits_platform_group,
  pg_catalog.pg_has_role(l.oid, t.platform_group, 'MEMBER') AS member_of_platform_group,
  EXISTS (
    SELECT 1 FROM privileged AS p
    WHERE p.oid <> l.oid AND pg_catalog.pg_has_role(l.oid, p.oid, 'MEMBER')
  ) AS reaches_privileged_role,
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members AS m
    WHERE m.admin_option AND pg_catalog.pg_has_role(l.oid, m.member, 'MEMBER')
  ) AS holds_admin_option,
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_database AS d
    WHERE d.datname = pg_catalog.current_database() AND pg_catalog.pg_has_role(l.oid, d.datdba, 'MEMBER')
  ) AS owns_database,
  EXISTS (
    SELECT 1 FROM app_schemas AS s
    WHERE pg_catalog.pg_has_role(l.oid, s.nspowner, 'MEMBER')
  ) AS owns_schema,
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c JOIN app_schemas AS s ON s.oid = c.relnamespace
    WHERE pg_catalog.pg_has_role(l.oid, c.relowner, 'MEMBER')
  ) AS owns_relation,
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS f JOIN app_schemas AS s ON s.oid = f.pronamespace
    WHERE pg_catalog.pg_has_role(l.oid, f.proowner, 'MEMBER')
  ) AS owns_function,
  t.lookup_function IS NOT NULL AS lookup_function_exists,
  pg_catalog.has_function_privilege(l.oid, t.lookup_function, 'EXECUTE') AS can_execute_lookup,
  pg_catalog.has_function_privilege(l.oid, t.lookup_function, 'EXECUTE WITH GRANT OPTION') AS can_grant_lookup,
  (
    EXISTS (
      SELECT 1 FROM pg_catalog.pg_class AS c JOIN app_schemas AS s ON s.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) AS a
      WHERE a.grantee = l.oid
    )
    OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc AS f JOIN app_schemas AS s ON s.oid = f.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(f.proacl) AS a
      WHERE a.grantee = l.oid
    )
    OR EXISTS (
      SELECT 1 FROM app_schemas AS s CROSS JOIN LATERAL pg_catalog.aclexplode(s.nspacl) AS a
      WHERE a.grantee = l.oid
    )
  ) AS has_direct_grants,
  (
    pg_catalog.has_database_privilege(l.oid, pg_catalog.current_database(), 'CREATE')
    OR EXISTS (
      SELECT 1 FROM app_schemas AS s
      WHERE pg_catalog.has_schema_privilege(l.oid, s.oid, 'CREATE')
    )
  ) AS can_create_objects,
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c JOIN app_schemas AS s ON s.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND pg_catalog.has_table_privilege(l.oid, c.oid, 'DELETE')
  ) AS can_delete,
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c JOIN app_schemas AS s ON s.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND pg_catalog.has_table_privilege(l.oid, c.oid, 'TRUNCATE')
  ) AS can_truncate
FROM login AS l CROSS JOIN target AS t`;

/** Client-side limit for the identity query (pg per-query query_timeout, client.js L702-735). */
export const IDENTITY_QUERY_TIMEOUT_MS = 5_000;

/** The error message pg uses when query_timeout expires (pg/lib/client.js L707). */
const QUERY_TIMEOUT_MESSAGE = 'Query read timeout';

/** Required of both logins. */
const SHARED_FLAGS: Readonly<Partial<Record<IdentityFlag, boolean>>> = {
  current_user_is_session_user: true,
  can_login: true,
  superuser: false,
  createrole: false,
  createdb: false,
  replication: false,
  app_group_exists: true,
  platform_group_exists: true,
  reaches_privileged_role: false,
  holds_admin_option: false,
  owns_database: false,
  owns_schema: false,
  owns_relation: false,
  owns_function: false,
  lookup_function_exists: true,
  can_grant_lookup: false,
  has_direct_grants: false,
  can_create_objects: false,
  can_truncate: false,
};

/**
 * The application login (DB_APP_USER):
 * - no BYPASSRLS;
 * - inherits ai_call_app;
 * - not a member of ai_call_platform;
 * - may run the pre-login lookup;
 * - no DELETE anywhere (migration 012 grants none).
 */
export const APP_LOGIN_EXPECTATION: LoginExpectation = Object.freeze({
  pool: 'app',
  flags: Object.freeze({
    ...SHARED_FLAGS,
    bypassrls: false,
    inherits_app_group: true,
    member_of_platform_group: false,
    can_execute_lookup: true,
    can_delete: false,
  }),
});

/**
 * The platform login (DB_PLATFORM_USER):
 * - BYPASSRLS on the login itself;
 * - inherits ai_call_platform;
 * - not a member of ai_call_app;
 * - may not run the tenant login lookup.
 *
 * DELETE is not checked: migration 012 grants the platform role DELETE on role_permissions.
 */
export const PLATFORM_LOGIN_EXPECTATION: LoginExpectation = Object.freeze({
  pool: 'platform',
  flags: Object.freeze({
    ...SHARED_FLAGS,
    bypassrls: true,
    inherits_platform_group: true,
    member_of_app_group: false,
    can_execute_lookup: false,
  }),
});

/**
 * Checks the identity statement's rows against one pool's expectation. Returns the failure
 * codes; an empty list means the login is acceptable. Anything other than exactly one row with
 * exactly the expected columns and value types is 'malformed_response'.
 */
export function evaluateLoginIdentity(
  rows: unknown,
  expectedUser: string,
  expectation: LoginExpectation,
): IdentityFailure[] {
  if (!Array.isArray(rows) || rows.length !== 1) {
    return ['malformed_response'];
  }
  const row: unknown = rows[0];
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    return ['malformed_response'];
  }
  const record = row as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== IDENTITY_COLUMNS.length || !IDENTITY_COLUMNS.every((column) => Object.hasOwn(record, column))) {
    return ['malformed_response'];
  }
  if (typeof record['session_user_name'] !== 'string') {
    return ['malformed_response'];
  }
  const wellTyped = IDENTITY_FLAGS.every((flag) => {
    const value = record[flag];
    return value === null || typeof value === 'boolean';
  });
  if (!wellTyped) {
    return ['malformed_response'];
  }

  const failures: IdentityFailure[] = [];
  if (record['session_user_name'] !== expectedUser) {
    failures.push('session_user_mismatch');
  }
  for (const flag of IDENTITY_FLAGS) {
    const required = expectation.flags[flag];
    // null (PostgreSQL could not answer) never equals the required value: it fails closed.
    if (required !== undefined && record[flag] !== required) {
      failures.push(flag);
    }
  }
  return failures;
}

/** The query config sent to pg: the fixed statement and a client-side timeout. */
export interface IdentityQueryConfig {
  readonly text: string;
  readonly query_timeout: number;
}

/** The only client capability the check needs: running one query config. */
export interface IdentityQueryClient {
  query(config: IdentityQueryConfig): Promise<unknown>;
}

/**
 * Runs the fixed identity statement on a newly connected client and evaluates it. Never throws:
 * a query error or timeout becomes a failure code.
 */
export async function checkLoginIdentity(
  client: IdentityQueryClient,
  expectedUser: string,
  expectation: LoginExpectation,
): Promise<IdentityFailure[]> {
  const config: IdentityQueryConfig = { text: LOGIN_IDENTITY_SQL, query_timeout: IDENTITY_QUERY_TIMEOUT_MS };
  let result: unknown;
  try {
    result = await client.query(config);
  } catch (error: unknown) {
    return [error instanceof Error && error.message === QUERY_TIMEOUT_MESSAGE ? 'query_timeout' : 'query_failed'];
  }
  const rows = typeof result === 'object' && result !== null ? (result as { rows?: unknown }).rows : undefined;
  return evaluateLoginIdentity(rows, expectedUser, expectation);
}
