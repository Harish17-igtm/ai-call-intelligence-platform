/**
 * Liveness check (M0 Step 3): answers "is the API process running?".
 *
 * It deliberately checks NOTHING else: no PostgreSQL, Redis, RustFS or S3, and it reveals
 * no configuration, hostnames or versions.
 */
import { Router } from 'express';

export const healthRouter: Router = Router();

healthRouter.get('/', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ status: 'ok', service: 'ai-call-intelligence-api' });
});
