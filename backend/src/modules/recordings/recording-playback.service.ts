/**
 * Temporary playback access to a private recording (Day 4, C14), in the order the owner required:
 *
 *   1. Authenticate and authorize the caller (middleware, before this module).
 *   2. Verify the recording is visible to the caller, not deleted and 'uploaded' (one tenant
 *      transaction, the shared rule in recordings-scope.ts), and that the object exists.
 *   3. Create the signed link in memory (offline; 300 s by default, 900 s at most).
 *   4. Insert the audit event 'recording.playback_url_issued' and COMMIT. The insert repeats the
 *      visibility and status checks in the same statement, so a recording that stopped being
 *      available in between yields no row and no link.
 *   5. Only then return the link.
 *
 * Fail closed: any failure before step 5 returns no link. A missing object or unavailable storage
 * is a generic storage error (503) with NO audit row; an audit or commit failure discards the link.
 * Recordings that are hidden, missing or deleted raise the same RecordingNotFoundError.
 *
 * The audit row follows the existing audit-log design (migrations 008 and 014): actor_type 'user',
 * user_id = the caller (the trigger requires it to equal the tenant context), entity
 * 'call_recording', and details with the role and the lifetime only. Never written or logged: the
 * link, the object key, the bucket or any credential.
 */
import { type AuthenticatedTenantContext, withTenantTransaction } from '../../database/connection.js';
import type { TenantRoleCode } from '../../middleware/authorization.middleware.js';
import type { RecordingStore } from '../../storage/s3.service.js';
import { type PlaybackUrlSigner, DEFAULT_PLAYBACK_SECONDS } from '../../storage/signed-url.service.js';
import { StorageUnavailableError } from '../../storage/storage-errors.js';
import { visibilitySql } from './recordings-scope.js';

export const PLAYBACK_AUDIT_ACTION = 'recording.playback_url_issued';

/** $3 is the recording id. Returns the stored location and type only for a visible recording. */
export function buildPlaybackLookupSql(role: TenantRoleCode): string {
  return (
    'SELECT r.recording_id, r.storage_key, r.mime_type, r.upload_status FROM public.call_recordings r ' +
    `WHERE r.organization_id = $1 AND r.deleted_at IS NULL AND ${visibilitySql(role)} ` +
    'AND r.recording_id = $3::bigint'
  );
}

/** $3 is the recording id, $4 the details JSON. Inserts one row only if the recording is still playable. */
export function buildPlaybackAuditSql(role: TenantRoleCode): string {
  return (
    'INSERT INTO public.audit_logs (organization_id, actor_type, user_id, action, entity_type, entity_id, details) ' +
    "SELECT r.organization_id, 'user'::varchar, $2::bigint, 'recording.playback_url_issued'::varchar, " +
    "'call_recording'::varchar, r.recording_id::text, $4::jsonb " +
    'FROM public.call_recordings r ' +
    `WHERE r.organization_id = $1 AND r.deleted_at IS NULL AND r.upload_status = 'uploaded' AND ${visibilitySql(role)} ` +
    'AND r.recording_id = $3::bigint RETURNING audit_log_id'
  );
}

/** The recording does not exist, is deleted, or is not visible to the caller (indistinguishable). */
export class RecordingNotFoundError extends Error {
  constructor() {
    super('The recording was not found.');
    this.name = 'RecordingNotFoundError';
  }
}

/** The recording exists and is visible, but its upload is not 'uploaded' (still uploading, or failed). */
export class RecordingNotPlayableError extends Error {
  constructor() {
    super('The recording is not ready for playback.');
    this.name = 'RecordingNotPlayableError';
  }
}

export interface PlaybackDependencies {
  readonly store: Pick<RecordingStore, 'headRecordingObject'>;
  readonly signer: PlaybackUrlSigner;
}

export interface PlaybackGrant {
  readonly url: string;
  readonly expiresAt: string;
  readonly expiresInSeconds: number;
  readonly contentType: string;
}

export async function issuePlaybackUrl(
  context: AuthenticatedTenantContext,
  role: TenantRoleCode,
  recordingId: string,
  dependencies: PlaybackDependencies,
  expiresInSeconds: number = DEFAULT_PLAYBACK_SECONDS,
): Promise<PlaybackGrant> {
  // Step 2a: visibility, deletion and upload status.
  const rows = await withTenantTransaction(context, async (client) => {
    const result = await client.query(buildPlaybackLookupSql(role), [context.organizationId, context.userId, recordingId]);
    return result.rows;
  });
  const [row] = rows;
  if (rows.length === 0 || row === undefined) {
    throw new RecordingNotFoundError();
  }
  const storageKey = row['storage_key'];
  const contentType = row['mime_type'];
  if (rows.length !== 1 || typeof storageKey !== 'string' || typeof contentType !== 'string') {
    throw new StorageUnavailableError();
  }
  if (row['upload_status'] !== 'uploaded') {
    throw new RecordingNotPlayableError();
  }

  // Step 2b: the object must exist. A missing object is a generic 503: no link, no audit row.
  const stored = await dependencies.store.headRecordingObject(context.organizationId, storageKey);
  if (stored === null) {
    throw new StorageUnavailableError();
  }

  // Step 3: sign in memory.
  const signed = await dependencies.signer.createPlaybackUrl({
    organizationId: context.organizationId,
    key: storageKey,
    contentType,
    expiresInSeconds,
  });

  // Step 4: audit event, committed before anything is returned.
  const details = JSON.stringify({ role, expiresInSeconds: signed.expiresInSeconds });
  const audited = await withTenantTransaction(context, async (client) => {
    const result = await client.query(buildPlaybackAuditSql(role), [
      context.organizationId,
      context.userId,
      recordingId,
      details,
    ]);
    return result.rows;
  });
  if (audited.length !== 1) {
    // The recording stopped being visible or playable since step 2: nothing was audited.
    throw new RecordingNotFoundError();
  }

  // Step 5.
  return {
    url: signed.url,
    expiresAt: signed.expiresAt.toISOString(),
    expiresInSeconds: signed.expiresInSeconds,
    contentType,
  };
}
