/**
 * Unit tests for src/modules/recordings/recording-playback.service.ts (Day 4, C14): the owner's
 * order authenticate -> visibility and object -> sign in memory -> audit and commit -> return, and
 * the fail-closed rules. The database module, the store and the signer are fakes that record the
 * order of calls. No database, RustFS, network or .env access. All values are fabricated.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ withTenantTransaction: vi.fn(), query: vi.fn(), head: vi.fn(), sign: vi.fn() }));
vi.mock('../../src/database/connection.js', () => ({ withTenantTransaction: mocks.withTenantTransaction }));

import {
  PLAYBACK_AUDIT_ACTION,
  RecordingNotFoundError,
  RecordingNotPlayableError,
  buildPlaybackAuditSql,
  buildPlaybackLookupSql,
  issuePlaybackUrl,
} from '../../src/modules/recordings/recording-playback.service.js';
import { visibilitySql } from '../../src/modules/recordings/recordings-scope.js';
import { StorageUnavailableError } from '../../src/storage/storage-errors.js';

const CONTEXT = { organizationId: 'org_fake_d4', userId: '4242' } as const;
const KEY = 'tenants/org_fake_d4/recordings/2026/11/0f8fad5b-d9cb-469f-a165-70867728950e.wav';
const URL_TEXT = 'http://127.0.0.1:9000/fake-bucket/FAKE?X-Amz-Signature=FAKESIGNATURE';
const EXPIRES_AT = new Date('2026-11-26T05:05:00.000Z');
let events: string[];

const deps = () => ({ store: { headRecordingObject: mocks.head }, signer: { createPlaybackUrl: mocks.sign } });
const isAudit = (sql: unknown): boolean => typeof sql === 'string' && sql.startsWith('INSERT INTO public.audit_logs');

let lookupRows: unknown[];
let auditRows: unknown[];
let auditError: unknown;

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  events = [];
  lookupRows = [{ recording_id: '101', storage_key: KEY, mime_type: 'audio/wav', upload_status: 'uploaded' }];
  auditRows = [{ audit_log_id: '9' }];
  auditError = undefined;
  mocks.withTenantTransaction.mockImplementation(
    async (_context: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }),
  );
  mocks.query.mockImplementation(async (sql: string) => {
    if (isAudit(sql)) {
      events.push('audit');
      if (auditError !== undefined) {
        throw auditError;
      }
      return { rows: auditRows };
    }
    events.push('lookup');
    return { rows: lookupRows };
  });
  mocks.head.mockImplementation(async () => {
    events.push('head');
    return { sizeBytes: 32044, contentType: 'audio/wav' };
  });
  mocks.sign.mockImplementation(async () => {
    events.push('sign');
    return { url: URL_TEXT, expiresInSeconds: 300, expiresAt: EXPIRES_AT };
  });
});

describe('SQL', () => {
  it.each(['EMPLOYEE', 'MANAGER', 'COMPANY_ADMIN'] as const)('%s: both statements use organization, deletion and the shared visibility rule', (role) => {
    for (const sql of [buildPlaybackLookupSql(role), buildPlaybackAuditSql(role)]) {
      expect(sql).toContain('r.organization_id = $1');
      expect(sql).toContain('r.deleted_at IS NULL');
      expect(sql).toContain(visibilitySql(role));
      expect(sql).toContain('r.recording_id = $3::bigint');
    }
    // The audit insert re-checks that the recording is still playable, in the same statement.
    expect(buildPlaybackAuditSql(role)).toContain("r.upload_status = 'uploaded'");
  });

  it('the audit insert follows the audit-log design and contains no link, key or bucket', () => {
    const sql = buildPlaybackAuditSql('EMPLOYEE');
    expect(PLAYBACK_AUDIT_ACTION).toBe('recording.playback_url_issued');
    expect(sql).toContain("'user'::varchar");
    expect(sql).toContain("'recording.playback_url_issued'::varchar");
    expect(sql).toContain("'call_recording'::varchar");
    expect(sql).toContain('$2::bigint');
    expect(sql).not.toMatch(/storage_key|storage_bucket|http/i);
  });
});

describe('issuePlaybackUrl: success', () => {
  it('follows the required order and returns the link only after the audit insert', async () => {
    const grant = await issuePlaybackUrl(CONTEXT, 'EMPLOYEE', '101', deps());

    expect(events).toEqual(['lookup', 'head', 'sign', 'audit']);
    expect(grant).toEqual({ url: URL_TEXT, expiresAt: '2026-11-26T05:05:00.000Z', expiresInSeconds: 300, contentType: 'audio/wav' });
    expect(mocks.withTenantTransaction).toHaveBeenCalledTimes(2);
    for (const [context] of mocks.withTenantTransaction.mock.calls) {
      expect(context).toEqual(CONTEXT);
    }
    expect(mocks.head).toHaveBeenCalledWith('org_fake_d4', KEY);
    expect(mocks.sign).toHaveBeenCalledWith({ organizationId: 'org_fake_d4', key: KEY, contentType: 'audio/wav', expiresInSeconds: 300 });
  });

  it('writes one audit row with the caller, the recording and only the role and lifetime as details', async () => {
    await issuePlaybackUrl(CONTEXT, 'MANAGER', '101', deps());

    const audit = mocks.query.mock.calls.find(([sql]) => isAudit(sql));
    expect(audit?.[0]).toBe(buildPlaybackAuditSql('MANAGER'));
    const [organizationId, userId, recordingId, details] = audit?.[1] as string[];
    expect([organizationId, userId, recordingId]).toEqual(['org_fake_d4', '4242', '101']);
    expect(JSON.parse(details ?? '')).toEqual({ role: 'MANAGER', expiresInSeconds: 300 });
    for (const value of [URL_TEXT, KEY, 'fake-bucket', 'X-Amz']) {
      expect(JSON.stringify(audit?.[1])).not.toContain(value);
    }
  });
});

describe('issuePlaybackUrl: nothing is returned unless every step succeeded', () => {
  it('a recording that is missing, hidden or deleted gives RecordingNotFoundError: no object lookup, no link, no audit', async () => {
    lookupRows = [];
    await expect(issuePlaybackUrl(CONTEXT, 'EMPLOYEE', '999', deps())).rejects.toBeInstanceOf(RecordingNotFoundError);
    expect(events).toEqual(['lookup']);
  });

  it.each(['failed', 'uploading'])('an upload that is %s is not playable: no object lookup, no link, no audit', async (status) => {
    lookupRows = [{ recording_id: '101', storage_key: KEY, mime_type: 'audio/wav', upload_status: status }];
    await expect(issuePlaybackUrl(CONTEXT, 'COMPANY_ADMIN', '101', deps())).rejects.toBeInstanceOf(RecordingNotPlayableError);
    expect(events).toEqual(['lookup']);
  });

  it('a missing object is a generic storage failure: no link and no audit', async () => {
    mocks.head.mockResolvedValue(null);
    await expect(issuePlaybackUrl(CONTEXT, 'EMPLOYEE', '101', deps())).rejects.toBeInstanceOf(StorageUnavailableError);
    expect(events).toEqual(['lookup']);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('unavailable storage: no link and no audit', async () => {
    mocks.head.mockRejectedValue(new StorageUnavailableError());
    await expect(issuePlaybackUrl(CONTEXT, 'EMPLOYEE', '101', deps())).rejects.toBeInstanceOf(StorageUnavailableError);
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(events.includes('audit')).toBe(false);
  });

  it('a signing failure: no audit', async () => {
    mocks.sign.mockRejectedValue(new StorageUnavailableError());
    await expect(issuePlaybackUrl(CONTEXT, 'EMPLOYEE', '101', deps())).rejects.toBeInstanceOf(StorageUnavailableError);
    expect(events.includes('audit')).toBe(false);
  });

  it('an audit failure discards the link: the error is thrown and no grant is returned', async () => {
    auditError = new Error('fake audit database failure');
    const outcome = await issuePlaybackUrl(CONTEXT, 'EMPLOYEE', '101', deps()).then(
      (grant) => ({ grant }),
      (error: unknown) => ({ error }),
    );
    expect(outcome).toEqual({ error: auditError });
    expect(JSON.stringify(outcome)).not.toContain('X-Amz');
  });

  it('an audit insert that affects no row (recording changed in between) gives RecordingNotFoundError and no link', async () => {
    auditRows = [];
    await expect(issuePlaybackUrl(CONTEXT, 'EMPLOYEE', '101', deps())).rejects.toBeInstanceOf(RecordingNotFoundError);
  });

  it('an unexpected lookup row is a generic storage failure', async () => {
    lookupRows = [{ recording_id: '101', storage_key: null, mime_type: 'audio/wav', upload_status: 'uploaded' }];
    await expect(issuePlaybackUrl(CONTEXT, 'EMPLOYEE', '101', deps())).rejects.toBeInstanceOf(StorageUnavailableError);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});
