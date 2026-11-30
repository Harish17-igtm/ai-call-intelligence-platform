/**
 * Recordings API (Day 3, C10; Day 4, C13/C14), mounted at /api/recordings.
 *
 * Employees only (approved permissions recordings.upload and recordings.read.own):
 *   POST /                              - upload one recording (multipart/form-data, streamed)
 *   GET  /mine                          - the signed-in employee's own uploads (newest first, at most 20)
 *
 * Employees, managers and company admins (what each may see is decided in SQL, see recordings-scope.ts):
 *   GET  /                              - recording history (employee: own; manager: direct reports; admin: all)
 *   GET  /:recordingId                  - one recording's details
 *   POST /:recordingId/playback-url     - a short-lived playback link (also writes an audit event)
 *
 * Every request runs, in this order: Cache-Control no-store -> authenticate (Bearer token plus a
 * database re-check of the account) -> requireTenantContext -> requireRoles for that route. The
 * organization always comes from the verified token; Row-Level Security applies to every query.
 * There is no download, update or delete route. "/mine" is declared before "/:recordingId".
 */
import { Router } from 'express';
import { authenticate } from '../middleware/authentication.middleware.js';
import { requireRoles } from '../middleware/authorization.middleware.js';
import { requireTenantContext } from '../middleware/tenant.middleware.js';
import {
  getRecordingHandler,
  listRecordingEmployeeOptionsHandler,
  listRecordingsHandler,
  playbackUrlHandler,
} from '../modules/recordings/recordings-history.controller.js';
import { listMyRecordingsHandler, uploadRecordingHandler } from '../modules/recordings/recordings.controller.js';

export function createRecordingsRouter(): Router {
  const router = Router();
  const employeesOnly = requireRoles('EMPLOYEE');
  const everyTenantRole = requireRoles('COMPANY_ADMIN', 'MANAGER', 'EMPLOYEE');

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(authenticate, requireTenantContext);

  router.post('/', employeesOnly, uploadRecordingHandler);
  router.get('/mine', employeesOnly, listMyRecordingsHandler);

  router.get('/employee-options', everyTenantRole, listRecordingEmployeeOptionsHandler);
  router.get('/', everyTenantRole, listRecordingsHandler);
  router.get('/:recordingId', everyTenantRole, getRecordingHandler);
  router.post('/:recordingId/playback-url', everyTenantRole, playbackUrlHandler);

  return router;
}
