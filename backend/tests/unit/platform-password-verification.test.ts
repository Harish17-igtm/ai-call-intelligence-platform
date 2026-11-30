import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ hashPassword: vi.fn(), verifyPassword: vi.fn() }));
vi.mock('../../src/modules/auth/password.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/password.service.js')>()),
  hashPassword: mocks.hashPassword,
  verifyPassword: mocks.verifyPassword,
}));

import { InvalidPasswordHashError } from '../../src/modules/auth/password.service.js';
const PASSWORD = 'Fabricated-Password-123!';
const DUMMY_HASH = '$argon2id$FAKE-dummy-hash';
const VALID_HASH = '$argon2id$FAKE-valid-hash';

beforeEach(() => {
  vi.resetModules();
  mocks.hashPassword.mockReset().mockResolvedValue(DUMMY_HASH);
  mocks.verifyPassword.mockReset().mockResolvedValue(false);
});

describe('platform password verification', () => {
  it('uses Argon2id verification for a known valid hash', async () => {
    mocks.verifyPassword.mockResolvedValueOnce(true);
    const { verifyPlatformPassword: verify } = await import('../../src/modules/platform-auth/platform-password-verification.js');
    await expect(verify(PASSWORD, VALID_HASH)).resolves.toBe('match');
    expect(mocks.verifyPassword).toHaveBeenCalledWith(PASSWORD, VALID_HASH);
    expect(mocks.hashPassword).not.toHaveBeenCalled();
  });

  it('performs dummy Argon2id verification for an unknown account', async () => {
    const { verifyPlatformPassword: verify } = await import('../../src/modules/platform-auth/platform-password-verification.js');
    await expect(verify(PASSWORD, null)).resolves.toBe('mismatch');
    expect(mocks.hashPassword).toHaveBeenCalledTimes(1);
    expect(mocks.verifyPassword).toHaveBeenCalledWith(PASSWORD, DUMMY_HASH);
  });

  it('performs dummy verification after a malformed stored hash', async () => {
    mocks.verifyPassword.mockRejectedValueOnce(new InvalidPasswordHashError()).mockResolvedValueOnce(false);
    const { verifyPlatformPassword: verify } = await import('../../src/modules/platform-auth/platform-password-verification.js');
    await expect(verify(PASSWORD, 'malformed')).resolves.toBe('invalid_hash');
    expect(mocks.verifyPassword).toHaveBeenNthCalledWith(1, PASSWORD, 'malformed');
    expect(mocks.verifyPassword).toHaveBeenNthCalledWith(2, PASSWORD, DUMMY_HASH);
  });

  it('prepares dummy work and reuses it', async () => {
    const { preparePlatformPasswordVerification: prepare, verifyPlatformPassword: verify } =
      await import('../../src/modules/platform-auth/platform-password-verification.js');
    await prepare();
    await verify(PASSWORD, null);
    expect(mocks.hashPassword).toHaveBeenCalledTimes(1);
  });

  it('fails closed if dummy hash preparation fails without exposing input', async () => {
    mocks.hashPassword.mockRejectedValue(new Error(`secret ${PASSWORD}`));
    const { verifyPlatformPassword: verify } = await import('../../src/modules/platform-auth/platform-password-verification.js');
    await expect(verify(PASSWORD, null)).rejects.toMatchObject({
      name: 'PlatformPasswordVerificationError',
      message: 'Platform authentication could not be completed.',
    });
  });
});
