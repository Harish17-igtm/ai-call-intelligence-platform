/**
 * Employee ids are UUIDs (migration 017): canonical text form only, normalized to lower case.
 * All identifiers here are synthetic.
 */
import { describe, expect, it } from 'vitest';
import { isValidEmployeeId, isValidUserId, normalizeEmployeeId } from '../../src/common/tenant-identifiers.js';
import { createEmployeeSchema, updateEmployeeSchema } from '../../src/modules/employees/employees.validation.js';

const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

describe('employee id (UUID)', () => {
  it('accepts the canonical form and normalizes upper case to lower case', () => {
    expect(isValidEmployeeId(ID)).toBe(true);
    expect(normalizeEmployeeId(ID.toUpperCase())).toBe(ID);
    expect(normalizeEmployeeId(ID)).toBe(ID);
  });

  it.each([
    ['the old BIGINT form', '601'],
    ['empty text', ''],
    ['no hyphens', '0a1b2c3d4e5f4a6b8c7d9e0f1a2b3c4d'],
    ['braces', `{${ID}}`],
    ['a urn prefix', `urn:uuid:${ID}`],
    ['surrounding space', ` ${ID}`],
    ['a trailing newline', `${ID}\n`],
    ['one character too short', ID.slice(0, -1)],
    ['one character too long', `${ID}0`],
    ['a non-hex character', ID.replace(/.$/, 'g')],
    ['a number', 601],
    ['null', null],
    ['an array', [ID]],
  ])('refuses %s', (_label, value) => {
    expect(isValidEmployeeId(value)).toBe(false);
    expect(normalizeEmployeeId(value)).toBeNull();
  });

  it('user ids stay positive BIGINT text, so a UUID is not a user id and the reverse', () => {
    expect(isValidUserId(ID)).toBe(false);
    expect(isValidEmployeeId('501')).toBe(false);
  });
});

describe('employee request schemas', () => {
  const base = {
    fullName: 'Fake Employee',
    email: 'fake.employee@example.test',
    employeeCode: 'FAKE-001',
    password: 'a-fake-password-123',
    roleCode: 'EMPLOYEE',
  } as const;

  it('manager ids are UUIDs, lower-cased; department ids stay numeric', () => {
    const parsed = createEmployeeSchema.parse({ ...base, managerEmployeeId: ID.toUpperCase(), departmentId: '12' });
    expect(parsed.managerEmployeeId).toBe(ID);
    expect(parsed.departmentId).toBe('12');
    expect(updateEmployeeSchema.parse({ managerEmployeeId: ID.toUpperCase() }).managerEmployeeId).toBe(ID);
    expect(updateEmployeeSchema.parse({ managerEmployeeId: null }).managerEmployeeId).toBeNull();
  });

  it('refuses a numeric manager id and a UUID department id', () => {
    expect(createEmployeeSchema.safeParse({ ...base, managerEmployeeId: '600' }).success).toBe(false);
    expect(createEmployeeSchema.safeParse({ ...base, departmentId: ID }).success).toBe(false);
    expect(updateEmployeeSchema.safeParse({ managerEmployeeId: '600' }).success).toBe(false);
  });
});
