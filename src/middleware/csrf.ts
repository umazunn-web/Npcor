import { RequestHandler } from 'express';
import { AppError } from '../lib/errors';

// State-changing requests must carry a custom header. Browsers only allow it
// cross-origin after a CORS preflight, which our origin allowlist controls.
export const requireClientHeader: RequestHandler = (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.header('x-npcms-client') !== 'web') {
    return next(new AppError(403, 'CSRF_REJECTED', 'Request rejected'));
  }
  next();
};
