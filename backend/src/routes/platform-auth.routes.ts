import { Router } from 'express';
import { authenticatePlatform } from '../middleware/platform-authentication.middleware.js';
import {
  platformIpRateLimit,
  platformLoginHandler,
  platformMeHandler,
} from '../modules/platform-auth/platform-auth.controller.js';

export function createPlatformAuthRouter(): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.post('/login', platformIpRateLimit, platformLoginHandler);
  router.get('/me', authenticatePlatform, platformMeHandler);
  return router;
}
