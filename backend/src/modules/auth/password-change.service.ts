/**
 * Changing one's own password (first sign-in with a temporary password, and later). Runs in the tenant transaction of the signed-in user:
 * the row is locked, the CURRENT password is verified against the stored Argon2id hash, the new password must satisfy the same policy as
 * every other password in the system (at least 12 characters, at most 1024 bytes) and must differ from the current one (which also
 * rejects re-using the temporary password), and the new Argon2id hash is stored together with must_change_password = FALSE in one
 * statement. Neither password is ever logged, returned or put in an error.
 */
import { type AuthenticatedTenantContext, withTenantTransaction } from '../../database/connection.js';
import { MAX_PASSWORD_BYTES, hashPassword, verifyPassword } from './password.service.js';

export const MIN_NEW_PASSWORD_CHARACTERS = 12;

export const LOCK_PASSWORD_ROW_SQL = 'SELECT password_hash FROM public.users WHERE user_id = $1 AND organization_id = $2 FOR UPDATE';
export const UPDATE_PASSWORD_SQL =
  'UPDATE public.users SET password_hash = $3, must_change_password = FALSE WHERE user_id = $1 AND organization_id = $2';

export type PasswordChangeRefusal = 'weak_password' | 'wrong_current_password' | 'same_password';

/** An expected refusal; the transaction was rolled back and nothing changed. Contains no password. */
export class PasswordChangeError extends Error {
  readonly reason: PasswordChangeRefusal;
  constructor(reason: PasswordChangeRefusal) {
    super('The password change was refused.');
    this.name = 'PasswordChangeError';
    this.reason = reason;
  }
}

/** The stored password hash could not be read. Contains no data. */
export class UnexpectedPasswordRowError extends Error {
  constructor() {
    super('The account password could not be read.');
    this.name = 'UnexpectedPasswordRowError';
  }
}

export const isAcceptableNewPassword = (value: unknown): value is string =>
  typeof value === 'string' && [...value].length >= MIN_NEW_PASSWORD_CHARACTERS && Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES;

export async function changeOwnPassword(context: AuthenticatedTenantContext, currentPassword: string, newPassword: string): Promise<void> {
  if (!isAcceptableNewPassword(newPassword)) {
    throw new PasswordChangeError('weak_password');
  }
  if (newPassword === currentPassword) {
    throw new PasswordChangeError('same_password');
  }
  await withTenantTransaction(context, async (client) => {
    const result = await client.query(LOCK_PASSWORD_ROW_SQL, [context.userId, context.organizationId]);
    const stored = result.rows[0]?.['password_hash'];
    if (result.rows.length !== 1 || typeof stored !== 'string') {
      throw new UnexpectedPasswordRowError();
    }
    if (!(await verifyPassword(currentPassword, stored))) {
      throw new PasswordChangeError('wrong_current_password');
    }
    if (await verifyPassword(newPassword, stored)) {
      throw new PasswordChangeError('same_password');
    }
    await client.query(UPDATE_PASSWORD_SQL, [context.userId, context.organizationId, await hashPassword(newPassword)]);
  });
}
