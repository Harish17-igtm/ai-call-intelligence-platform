/**
 * Unit tests for src/modules/auth/password-change.service.ts. The database is a fake tenant transaction that records every statement; the
 * REAL Argon2id password service is used, so the stored hashes are genuine. No database, network or .env access. All values fabricated.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ withTenantTransaction: vi.fn(), query: vi.fn() }));
vi.mock('../../src/database/connection.js', () => ({ withTenantTransaction: mocks.withTenantTransaction }));

import { hashPassword, verifyPassword } from '../../src/modules/auth/password.service.js';
import {
  LOCK_PASSWORD_ROW_SQL, PasswordChangeError, UPDATE_PASSWORD_SQL, UnexpectedPasswordRowError, changeOwnPassword, isAcceptableNewPassword,
} from '../../src/modules/auth/password-change.service.js';

const CONTEXT = { organizationId: 'org_pw_01', userId: '4242' } as const;
const TEMPORARY = 'Fake-Temporary-Pass-1!x';
const NEW_PASSWORD = 'Brand-New-Passw0rd-Chosen';
let storedHash = '';
let committed: boolean;

beforeAll(async () => { storedHash = await hashPassword(TEMPORARY); });
beforeEach(() => {
  committed = false;
  mocks.withTenantTransaction.mockReset();
  mocks.query.mockReset();
  mocks.query.mockImplementation(async (sql: string) => (sql === LOCK_PASSWORD_ROW_SQL ? { rows: [{ password_hash: storedHash }] } : { rows: [] }));
  mocks.withTenantTransaction.mockImplementation(async (_c: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => {
    const result = await work({ query: mocks.query });
    committed = true;
    return result;
  });
});
const executed = (): string[] => mocks.query.mock.calls.map(([sql]) => sql as string);
const wasRefused = async (promise: Promise<void>): Promise<string | undefined> => promise.then(() => undefined, (e: unknown) => (e instanceof PasswordChangeError ? e.reason : 'other'));

describe('changeOwnPassword', () => {
  it('verifies the current password, stores a NEW Argon2id hash and clears must_change_password in one statement, in the tenant transaction', async () => {
    await changeOwnPassword(CONTEXT, TEMPORARY, NEW_PASSWORD);

    expect(mocks.withTenantTransaction).toHaveBeenCalledWith(CONTEXT, expect.any(Function));
    expect(executed()).toEqual([LOCK_PASSWORD_ROW_SQL, UPDATE_PASSWORD_SQL]);
    expect(UPDATE_PASSWORD_SQL).toContain('must_change_password = FALSE');
    expect(UPDATE_PASSWORD_SQL).toContain('password_hash = $3');
    const [userId, organizationId, newHash] = mocks.query.mock.calls[1]?.[1] as string[];
    expect([userId, organizationId]).toEqual(['4242', 'org_pw_01']);
    expect(newHash).toMatch(/^\$argon2id\$/);
    expect(newHash).not.toBe(storedHash);
    expect(await verifyPassword(NEW_PASSWORD, newHash as string)).toBe(true);
    expect(await verifyPassword(TEMPORARY, newHash as string)).toBe(false);
    expect(committed).toBe(true);
  });

  it('never puts a password into a SQL statement or its parameters (only the hash)', async () => {
    await changeOwnPassword(CONTEXT, TEMPORARY, NEW_PASSWORD);

    const everything = JSON.stringify(mocks.query.mock.calls);
    expect(everything).not.toContain(TEMPORARY);
    expect(everything).not.toContain(NEW_PASSWORD);
  });

  it('refuses a wrong current password: nothing is updated', async () => {
    expect(await wasRefused(changeOwnPassword(CONTEXT, 'not-the-temporary-password', NEW_PASSWORD))).toBe('wrong_current_password');
    expect(executed()).toEqual([LOCK_PASSWORD_ROW_SQL]);
    expect(committed).toBe(false);
  });

  it('refuses re-using the temporary password as the new one, before touching the database', async () => {
    expect(await wasRefused(changeOwnPassword(CONTEXT, TEMPORARY, TEMPORARY))).toBe('same_password');
    expect(mocks.withTenantTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['shorter than 12 characters', 'Short1!pass'],
    ['empty', ''],
    ['longer than 1024 bytes', 'é'.repeat(600)],
  ])('refuses a new password that is %s, before touching the database', async (_label, weak) => {
    expect(await wasRefused(changeOwnPassword(CONTEXT, TEMPORARY, weak))).toBe('weak_password');
    expect(mocks.withTenantTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['no row for the account', []],
    ['two rows', [{ password_hash: 'x' }, { password_hash: 'y' }]],
    ['a hash that is not text', [{ password_hash: null }]],
  ])('fails closed on %s (unexpected data, nothing updated)', async (_label, rows) => {
    mocks.query.mockImplementation(async () => ({ rows }));

    await expect(changeOwnPassword(CONTEXT, TEMPORARY, NEW_PASSWORD)).rejects.toBeInstanceOf(UnexpectedPasswordRowError);
    expect(executed()).not.toContain(UPDATE_PASSWORD_SQL);
  });

  it('the policy helper accepts exactly the shared rule (at least 12 characters, at most 1024 bytes)', () => {
    expect(isAcceptableNewPassword('a'.repeat(12))).toBe(true);
    expect(isAcceptableNewPassword('a'.repeat(11))).toBe(false);
    expect(isAcceptableNewPassword('a'.repeat(1024))).toBe(true);
    expect(isAcceptableNewPassword('a'.repeat(1025))).toBe(false);
    expect(isAcceptableNewPassword(12345678901234)).toBe(false);
  });
});
