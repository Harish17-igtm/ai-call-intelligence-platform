/**
 * Express application setup (M0 Step 3).
 *
 * Order matters:
 *   request logging -> security headers -> CORS -> JSON body parsing
 *   -> routes -> 404 handler -> error handler (always last)
 *
 * No authentication or tenant middleware yet; those come in later steps.
 */
import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express from 'express';
import type { Express, RequestHandler } from 'express';
import helmet from 'helmet';
import { logger } from './common/logger.js';
import { getEnvironment } from './config/environment.js';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createDepartmentsRouter } from './routes/departments.routes.js';
import { createEmployeesRouter } from './routes/employees.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { createDashboardRouter } from './routes/dashboard.routes.js';
import { createCallCategoriesRouter, createProductServicesRouter } from './routes/lookups.routes.js';
import { createRecordingsRouter } from './routes/recordings.routes.js';
import { createPlatformAuthRouter } from './routes/platform-auth.routes.js';
import { createPlatformRouter } from './routes/platform.routes.js';

/**
 * Largest JSON body accepted. Audio uploads do not use the JSON parser: POST /api/recordings reads
 * its multipart body as a stream with its own limits (src/modules/recordings/upload-parser.ts).
 */
const JSON_BODY_LIMIT = '100kb';

/** Liveness checks are not written to the request log. */
const UNLOGGED_PATHS: ReadonlySet<string> = new Set(['/health']);

/** Keeps only the path: query strings may contain tokens or personal data. */
const pathOnly = (url: unknown): string => (typeof url === 'string' ? (url.split('?')[0] ?? '') : '');

/**
 * Request logging without raw HTTP objects.
 *
 * - Generates a new request id on the server for every request (a client-supplied
 *   X-Request-Id is never read) and returns it in the X-Request-Id response header.
 * - When the response has finished, writes ONE log entry containing only plain values:
 *   requestId, method, path (no query string), statusCode and durationMs.
 * - Never logs headers, cookies, query strings, bodies or the request/response objects.
 * - Level: 5xx -> error, 4xx -> warn, otherwise info.
 */
const requestLogger: RequestHandler = (req, res, next) => {
  const requestId = randomUUID();
  const startedAt = process.hrtime.bigint();
  const method = req.method;
  const path = pathOnly(req.originalUrl);
  let logged = false;

  res.setHeader('X-Request-Id', requestId);

  res.once('finish', () => {
    if (logged || UNLOGGED_PATHS.has(path)) {
      return;
    }
    logged = true;

    const statusCode = res.statusCode;
    const durationMs = Math.round(Number(process.hrtime.bigint() - startedAt) / 1_000) / 1_000;
    const entry = { requestId, method, path, statusCode, durationMs };

    if (statusCode >= 500) {
      logger.error(entry, 'Request completed');
    } else if (statusCode >= 400) {
      logger.warn(entry, 'Request completed');
    } else {
      logger.info(entry, 'Request completed');
    }
  });

  next();
};

export function createApp(): Express {
  const env = getEnvironment();
  const app = express();
  const localDevelopmentOrigins = new Set([
    env.corsOrigin,
    ...[3000, 3001, 3002].flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]),
  ]);

  app.disable('x-powered-by');

  app.use(requestLogger);
  app.use(helmet());
  app.use(cors({
    origin: env.isProduction
      ? env.corsOrigin
      : (origin, callback) => callback(null, origin === undefined || localDevelopmentOrigins.has(origin)),
  }));
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  app.use('/health', healthRouter);
  app.use('/api/auth', createAuthRouter());
  app.use('/api/platform/auth', createPlatformAuthRouter());
  app.use('/api/platform', createPlatformRouter());
  app.use('/api/departments', createDepartmentsRouter());
  app.use('/api/employees', createEmployeesRouter());
  app.use('/api/recordings', createRecordingsRouter());
  app.use('/api/dashboard', createDashboardRouter());
  app.use('/api/call-categories', createCallCategoriesRouter());
  app.use('/api/product-services', createProductServicesRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

/** The application instance used by server.ts (and later by tests). */
export const app: Express = createApp();
