/**
 * Unit tests for the Day 4 history: strict query validation (recordings-query.validation.ts) and the
 * history service (recordings-history.service.ts). The database module is a complete fake whose
 * client records every statement. No database, network or .env access. All values are fabricated.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ withTenantTransaction: vi.fn(), query: vi.fn() }));
vi.mock('../../src/database/connection.js', () => ({ withTenantTransaction: mocks.withTenantTransaction }));
// recordings.service.ts (the home of UnexpectedRecordingRowError) creates the real logger at import time.
vi.mock('../../src/common/logger.js', () => ({
  logger: { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() },
}));

import { UnexpectedRecordingRowError } from '../../src/modules/recordings/recordings.service.js';
import {
  EMPLOYEE_OPTIONS_LIMIT,
  buildEmployeeOptionsSql,
  buildDetailSql,
  buildHistoryStatements,
  getVisibleRecording,
  listVisibleRecordingEmployeeOptions,
  listVisibleRecordings,
} from '../../src/modules/recordings/recordings-history.service.js';
import {
  type HistoryQuery,
  hasNoQueryParameters,
  isRecordingId,
  parseEmployeeOptionsQuery,
  parseHistoryQuery,
} from '../../src/modules/recordings/recordings-query.validation.js';
import { visibilitySql } from '../../src/modules/recordings/recordings-scope.js';

const CONTEXT = { organizationId: 'org_fake_d4', userId: '4242' } as const;
/** 20:00 UTC on 25 November is already 26 November in India. */
const NOW = new Date('2026-11-25T20:00:00.000Z');
const DEFAULTS: HistoryQuery = {
  page: 1,
  pageSize: 20,
  from: null,
  to: null,
  categoryId: null,
  productServiceId: null,
  employeeId: null,
  uploadStatus: null,
  search: null,
  sortBy: null,
  sortDirection: null,
};

describe('parseHistoryQuery: accepted values', () => {
  it('defaults to page 1, 20 per page and no filters', () => {
    expect(parseHistoryQuery({}, NOW)).toEqual({ ok: true, value: DEFAULTS });
  });

  it('accepts every parameter, including today in India as the last date', () => {
    const query = {
      page: '3',
      pageSize: '100',
      from: '2026-11-01',
      to: '2026-11-26',
      categoryId: '2',
      productServiceId: '9',
      employeeId: '00000000-0000-4000-8000-000000000055',
      uploadStatus: 'failed',
      search: '  Fake Employee ',
      sortBy: 'filename',
      sortDirection: 'asc',
    };
    expect(parseHistoryQuery(query, NOW)).toEqual({
      ok: true,
      value: {
        page: 3,
        pageSize: 100,
        from: '2026-11-01',
        to: '2026-11-26',
        categoryId: '2',
        productServiceId: '9',
        employeeId: '00000000-0000-4000-8000-000000000055',
        uploadStatus: 'failed',
        search: 'Fake Employee',
        sortBy: 'filename',
        sortDirection: 'asc',
      },
    });
  });

  it('accepts a query object without a prototype, like the one Express builds', () => {
    const query = Object.assign(Object.create(null) as Record<string, string>, { page: '2' });
    expect(parseHistoryQuery(query, NOW)).toMatchObject({ ok: true, value: { page: 2 } });
  });
});

describe('parseHistoryQuery: everything else is refused', () => {
  it.each([
    ['page 0', { page: '0' }],
    ['a negative page', { page: '-1' }],
    ['a fractional page', { page: '1.5' }],
    ['a page with an exponent', { page: '1e2' }],
    ['a page with a leading zero', { page: '01' }],
    ['a page with a plus sign', { page: '+1' }],
    ['a non-numeric page', { page: 'abc' }],
    ['an empty page', { page: '' }],
    ['a page above 100000', { page: '100001' }],
    ['pageSize 0', { pageSize: '0' }],
    ['pageSize 101', { pageSize: '101' }],
    ['a fractional pageSize', { pageSize: '20.5' }],
    ['a negative pageSize', { pageSize: '-5' }],
    ['a repeated page', { page: ['1', '2'] }],
    ['a repeated filter', { categoryId: ['1', '2'] }],
    ['an impossible date', { from: '2026-02-30' }],
    ['month 13', { to: '2026-13-01' }],
    ['a day-first date', { from: '24-11-2026' }],
    ['a date before 2000', { from: '1999-12-31' }],
    ['a date after today in India', { to: '2026-11-27' }],
    ['from later than to', { from: '2026-11-20', to: '2026-11-10' }],
    ['category 0', { categoryId: '0' }],
    ['a negative employeeId', { employeeId: '-1' }],
    ['a fractional productServiceId', { productServiceId: '1.5' }],
    ['an id with 19 digits', { categoryId: '1234567890123456789' }],
    ['a numeric employeeId (the old BIGINT form)', { employeeId: '55' }],
    ['an employeeId without hyphens', { employeeId: '00000000000040008000000000000055' }],
    ['a braced employeeId', { employeeId: '{00000000-0000-4000-8000-000000000055}' }],
    ['an unknown uploadStatus', { uploadStatus: 'deleted' }],
    ['a one-character search', { search: 'a' }],
    ['an overlong search', { search: 'a'.repeat(101) }],
    ['a sort direction without a field', { sortDirection: 'asc' }],
    ['a sort field without a direction', { sortBy: 'filename' }],
    ['an unsupported sort field', { sortBy: 'recordingDate', sortDirection: 'asc' }],
    ['an unsupported sort direction', { sortBy: 'filename', sortDirection: 'sideways' }],
    ['an unknown parameter', { sort: 'asc' }],
    ['organizationId', { organizationId: 'other_org' }],
    ['a nested value', { page: { a: '1' } }],
  ])('%s', (_label, query) => {
    expect(parseHistoryQuery(query, NOW)).toEqual({ ok: false });
  });

  it('refuses a query that is not an object', () => {
    for (const query of [null, undefined, 'page=1', 7, ['page']]) {
      expect(parseHistoryQuery(query, NOW)).toEqual({ ok: false });
    }
  });
});

describe('search text: literal characters, safe validation (D5-02)', () => {
  it.each(['100%', '_x', 'a_b', '%%', 'C-418', "O'Neil", 'a\\b', 'தமிழ்'])('%j is accepted unchanged: wildcard-like characters are ordinary text', (text) => {
    expect(parseHistoryQuery({ search: text }, NOW)).toMatchObject({ ok: true, value: { search: text } });
    expect(parseEmployeeOptionsQuery({ search: text })).toEqual({ ok: true, value: text });
  });

  it.each([
    ['a NUL character', 'ab\u0000cd'],
    ['a newline', 'ab\ncd'],
    ['a bell character', '\u0007ab'],
    ['a C1 control character', 'ab\u0085cd'],
    ['a lone surrogate', 'ab\uD800cd'],
    ['only spaces', '    '],
  ])('%s is refused with a validation error, never sent to the database', (_label, text) => {
    expect(parseHistoryQuery({ search: text }, NOW)).toEqual({ ok: false });
    expect(parseEmployeeOptionsQuery({ search: text })).toEqual({ ok: false });
  });

  it('the history search uses strpos only: no LIKE, ILIKE, regular expression or ESCAPE, and the text is only a bound parameter', () => {
    const { listSql, countSql, listValues } = buildHistoryStatements(CONTEXT, 'COMPANY_ADMIN', { ...DEFAULTS, search: '100%_' });
    for (const sql of [listSql, countSql, buildEmployeeOptionsSql('COMPANY_ADMIN')]) {
      expect(sql).not.toMatch(/\bI?LIKE\b|\bSIMILAR\b|\bESCAPE\b|~\*?|@@/i);
      expect(sql).not.toContain('100%_');
    }
    expect(listValues).toContain('100%_');
  });

  it('the search covers filename, employee name, employee code and customer reference, case-insensitively', () => {
    const { countSql } = buildHistoryStatements(CONTEXT, 'EMPLOYEE', { ...DEFAULTS, search: 'abc' });
    expect(countSql).toContain('strpos(lower(r.original_filename), lower($3::text)) > 0');
    expect(countSql).toContain('strpos(lower(e.full_name), lower($3::text)) > 0');
    expect(countSql).toContain('strpos(lower(e.employee_code), lower($3::text)) > 0');
    expect(countSql).toContain("strpos(lower(COALESCE(r.customer_reference, '')), lower($3::text)) > 0");
    // The search is one extra condition on top of the role rule, never a replacement for it.
    expect(countSql).toContain('r.uploaded_by_user_id = $2::bigint');
  });
});

describe('employee options SQL (D5-02)', () => {
  it.each(['EMPLOYEE', 'MANAGER', 'COMPANY_ADMIN'] as const)('%s: valid for PostgreSQL, one row per employee, deterministic, at most 50', (role) => {
    const sql = buildEmployeeOptionsSql(role);
    // PostgreSQL rejects SELECT DISTINCT ... ORDER BY lower(col) when lower(col) is not selected.
    expect(sql).not.toMatch(/\bDISTINCT\b/i);
    expect(sql).toContain('GROUP BY e.employee_id, e.employee_code, e.full_name');
    expect(sql).toContain('ORDER BY lower(e.full_name) ASC, e.employee_id ASC LIMIT $4::int');
    expect(sql.indexOf('GROUP BY')).toBeLessThan(sql.indexOf('ORDER BY'));
    expect(sql).toContain(visibilitySql(role));
    expect(EMPLOYEE_OPTIONS_LIMIT).toBe(50);
  });

  it('the limit is always the constant, bound as a parameter', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await listVisibleRecordingEmployeeOptions(CONTEXT, 'MANAGER', 'Fa');
    expect(mocks.query.mock.calls[0]?.[1]).toEqual(['org_fake_d4', '4242', 'Fa', 50]);
  });
});

describe('parseEmployeeOptionsQuery', () => {
  it('accepts and trims a two-character-or-longer search', () => {
    expect(parseEmployeeOptionsQuery({ search: '  Fa  ' })).toEqual({ ok: true, value: 'Fa' });
  });

  it.each([
    ['a missing search', {}],
    ['a one-character search', { search: 'F' }],
    ['an overlong search', { search: 'x'.repeat(101) }],
    ['an unexpected parameter', { search: 'Fa', employeeId: '00000000-0000-4000-8000-000000000055' }],
    ['a repeated search', { search: ['Fa', 'Fake'] }],
  ])('%s is refused', (_label, query) => {
    expect(parseEmployeeOptionsQuery(query)).toEqual({ ok: false });
  });
});

describe('isRecordingId and hasNoQueryParameters', () => {
  it('accepts positive whole numbers of at most 18 digits only', () => {
    expect(['1', '42', '123456789012345678'].every(isRecordingId)).toBe(true);
    for (const value of ['0', '01', '-1', '1.5', '1e3', ' 1', '1 ', '', 'abc', '1234567890123456789', null, 7]) {
      expect(isRecordingId(value)).toBe(false);
    }
  });

  it('the dashboard takes no parameters at all', () => {
    expect(hasNoQueryParameters({})).toBe(true);
    expect(hasNoQueryParameters({ days: '7' })).toBe(false);
    expect(hasNoQueryParameters(null)).toBe(false);
  });
});

describe('buildHistoryStatements', () => {
  it.each(['EMPLOYEE', 'MANAGER', 'COMPANY_ADMIN'] as const)('%s: organization, deletion and the shared visibility rule', (role) => {
    const { listSql, countSql, listValues, countValues } = buildHistoryStatements(CONTEXT, role, DEFAULTS);

    for (const sql of [listSql, countSql]) {
      expect(sql).toContain('r.organization_id = $1');
      expect(sql).toContain('r.deleted_at IS NULL');
      expect(sql).toContain(visibilitySql(role));
      expect(sql).not.toMatch(/\bDELETE\b|\bUPDATE\b|\bINSERT\b/i);
    }
    expect(countValues).toEqual(['org_fake_d4', '4242']);
    expect(listValues).toEqual(['org_fake_d4', '4242', 20, 0]);
    expect(listSql).toContain('LIMIT $3::int OFFSET $4::int');
    expect(listSql).toContain('ORDER BY r.recording_date DESC, r.recording_id DESC');
  });

  it('filters are bound parameters: no value ever appears in the SQL text', () => {
    const query: HistoryQuery = {
      ...DEFAULTS,
      page: 3,
      pageSize: 50,
      from: '2026-11-01',
      to: '2026-11-24',
      categoryId: '2',
      productServiceId: '9',
      employeeId: '00000000-0000-4000-8000-000000000055',
      uploadStatus: 'uploaded',
      search: 'C-418',
    };
    const { listSql, listValues, countValues } = buildHistoryStatements(CONTEXT, 'COMPANY_ADMIN', query);

    expect(countValues).toEqual(['org_fake_d4', '4242', '2026-11-01', '2026-11-24', '2', '9', '00000000-0000-4000-8000-000000000055', 'uploaded', 'C-418']);
    expect(listValues).toEqual([...countValues, 50, 100]);
    for (const literal of ['2026-11-01', '2026-11-24', "'uploaded'", 'org_fake_d4', 'C-418']) {
      expect(listSql).not.toContain(literal);
    }
    expect(listSql).toContain('r.recording_date >= $3::date');
    expect(listSql).toContain('r.upload_status = $8::text');
    expect(listSql).toContain('strpos(lower(COALESCE(r.customer_reference, \'\')), lower($9::text)) > 0');
    expect(listSql).toContain('strpos(lower(e.full_name), lower($9::text)) > 0');
  });

  it('adds only allowlisted ordering while preserving a stable id tie-breaker', () => {
    const filename = buildHistoryStatements(CONTEXT, 'EMPLOYEE', {
      ...DEFAULTS,
      sortBy: 'filename',
      sortDirection: 'asc',
    });
    const uploadedAt = buildHistoryStatements(CONTEXT, 'MANAGER', {
      ...DEFAULTS,
      sortBy: 'uploadedAt',
      sortDirection: 'desc',
    });

    expect(filename.listSql).toContain('ORDER BY lower(r.original_filename) ASC, r.recording_id DESC');
    expect(uploadedAt.listSql).toContain('ORDER BY r.uploaded_at DESC NULLS LAST, r.recording_id DESC');
  });

  it.each(['EMPLOYEE', 'MANAGER', 'COMPANY_ADMIN'] as const)('%s employee choices keep tenant and visibility scope', (role) => {
    const sql = buildEmployeeOptionsSql(role);
    expect(sql).toContain('r.organization_id = $1');
    expect(sql).toContain('r.deleted_at IS NULL');
    expect(sql).toContain(visibilitySql(role));
    expect(sql).toContain('strpos(lower(e.full_name), lower($3::text)) > 0');
    expect(sql).toContain('LIMIT $4::int');
    expect(sql).not.toMatch(/\bDELETE\b|\bUPDATE\b|\bINSERT\b/i);
  });

  it('a filter can only narrow: the role rule stays in the statement beside the employeeId filter', () => {
    const { listSql } = buildHistoryStatements(CONTEXT, 'EMPLOYEE', { ...DEFAULTS, employeeId: '00000000-0000-4000-8000-000000000999' });
    expect(listSql).toContain('r.uploaded_by_user_id = $2::bigint');
    expect(listSql).toContain('r.employee_id = $3::uuid');
  });

  it('never selects the storage columns', () => {
    const { listSql } = buildHistoryStatements(CONTEXT, 'COMPANY_ADMIN', DEFAULTS);
    expect(listSql).not.toMatch(/storage_key|storage_bucket|storage_provider|file_sha256/);
    expect(buildDetailSql('COMPANY_ADMIN')).not.toMatch(/storage_key|storage_bucket|storage_provider|file_sha256/);
  });
});

const ROW = {
  recording_id: '101',
  original_filename: 'call.wav',
  recording_date: '2026-11-24',
  customer_reference: 'C-418',
  call_outcome: null,
  upload_status: 'uploaded',
  recording_status: 'uploaded',
  file_size_bytes: '32044',
  uploaded_at: new Date('2026-11-25T14:00:05.000Z'),
  created_at: new Date('2026-11-25T14:00:00.000Z'),
  employee_id: '00000000-0000-4000-8000-000000000055',
  employee_code: 'D3V-EMP-02',
  full_name: 'Fake Employee',
  category_name: 'Fake Category',
  product_service_name: 'Fake Product',
};
const DETAIL_ROW = { ...ROW, description: null, consent_version: 'v1', consent_declared_at: new Date('2026-11-25T13:59:00.000Z'), mime_type: 'audio/wav' };

beforeEach(() => {
  mocks.query.mockReset();
  mocks.withTenantTransaction.mockReset();
  mocks.withTenantTransaction.mockImplementation(
    async (_context: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }),
  );
});

describe('listVisibleRecordings', () => {
  it('returns the page with the total, shapes the rows and always reports analysis as pending', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ total: '41' }] }).mockResolvedValueOnce({ rows: [ROW] });

    const page = await listVisibleRecordings(CONTEXT, 'MANAGER', { ...DEFAULTS, page: 2 });

    expect(page).toEqual({
      page: 2,
      pageSize: 20,
      total: 41,
      recordings: [
        {
          recordingId: '101',
          employee: { employeeId: '00000000-0000-4000-8000-000000000055', employeeCode: 'D3V-EMP-02', fullName: 'Fake Employee' },
          originalFilename: 'call.wav',
          recordingDate: '2026-11-24',
          categoryName: 'Fake Category',
          productServiceName: 'Fake Product',
          customerReference: 'C-418',
          callOutcome: null,
          uploadStatus: 'uploaded',
          recordingStatus: 'uploaded',
          analysisStatus: 'pending',
          fileSizeBytes: 32044,
          uploadedAt: '2026-11-25T14:00:05.000Z',
          createdAt: '2026-11-25T14:00:00.000Z',
        },
      ],
    });
    expect(mocks.withTenantTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.withTenantTransaction.mock.calls[0]?.[0]).toEqual(CONTEXT);
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(page)).not.toMatch(/storage|bucket|tenants\//i);
  });

  it('an empty history is an empty list with a total of 0', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ total: '0' }] }).mockResolvedValueOnce({ rows: [] });
    await expect(listVisibleRecordings(CONTEXT, 'EMPLOYEE', DEFAULTS)).resolves.toEqual({ recordings: [], page: 1, pageSize: 20, total: 0 });
  });

  it('fails closed on an unexpected row or total', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ total: '1' }] }).mockResolvedValueOnce({ rows: [{ ...ROW, upload_status: 'deleted' }] });
    await expect(listVisibleRecordings(CONTEXT, 'EMPLOYEE', DEFAULTS)).rejects.toBeInstanceOf(UnexpectedRecordingRowError);

    mocks.query.mockResolvedValueOnce({ rows: [{ total: 'many' }] }).mockResolvedValueOnce({ rows: [] });
    await expect(listVisibleRecordings(CONTEXT, 'EMPLOYEE', DEFAULTS)).rejects.toBeInstanceOf(UnexpectedRecordingRowError);
  });
});

describe('listVisibleRecordingEmployeeOptions', () => {
  it('returns only validated employee option fields with scoped query values', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ employee_id: '00000000-0000-4000-8000-000000000055', employee_code: 'D3V-EMP-02', full_name: 'Fake Employee' }],
    });

    await expect(listVisibleRecordingEmployeeOptions(CONTEXT, 'MANAGER', 'Fake')).resolves.toEqual([
      { employeeId: '00000000-0000-4000-8000-000000000055', employeeCode: 'D3V-EMP-02', fullName: 'Fake Employee' },
    ]);
    expect(mocks.query).toHaveBeenCalledWith(buildEmployeeOptionsSql('MANAGER'), [
      'org_fake_d4',
      '4242',
      'Fake',
      EMPLOYEE_OPTIONS_LIMIT,
    ]);
  });

  it('fails closed on an unexpected employee row', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ employee_id: '0', employee_code: 'x', full_name: 'Fake' }] });
    await expect(listVisibleRecordingEmployeeOptions(CONTEXT, 'EMPLOYEE', 'Fake')).rejects.toBeInstanceOf(
      UnexpectedRecordingRowError,
    );
  });
});

describe('getVisibleRecording', () => {
  it('returns the detail with canPlay for an uploaded recording and no duration yet', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [DETAIL_ROW] });

    const detail = await getVisibleRecording(CONTEXT, 'EMPLOYEE', '101');

    expect(detail).toMatchObject({
      recordingId: '101',
      description: null,
      consentVersion: 'v1',
      consentDeclaredAt: '2026-11-25T13:59:00.000Z',
      contentType: 'audio/wav',
      durationSeconds: null,
      canPlay: true,
      analysisStatus: 'pending',
    });
    expect(mocks.query).toHaveBeenCalledWith(buildDetailSql('EMPLOYEE'), ['org_fake_d4', '4242', '101']);
  });

  it('a failed upload cannot be played', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ ...DETAIL_ROW, upload_status: 'failed', recording_status: null, uploaded_at: null }] });
    await expect(getVisibleRecording(CONTEXT, 'COMPANY_ADMIN', '101')).resolves.toMatchObject({ uploadStatus: 'failed', canPlay: false });
  });

  it('returns null when no row is visible (missing, hidden and deleted look the same)', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await expect(getVisibleRecording(CONTEXT, 'EMPLOYEE', '999')).resolves.toBeNull();
  });

  it('fails closed when more than one row comes back', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [DETAIL_ROW, DETAIL_ROW] });
    await expect(getVisibleRecording(CONTEXT, 'EMPLOYEE', '101')).rejects.toBeInstanceOf(UnexpectedRecordingRowError);
  });
});
