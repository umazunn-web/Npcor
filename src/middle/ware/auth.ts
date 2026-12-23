import { RequestHandler } from 'express';
import { env } from '../config/env';
import { AppError } from '../lib/errors';
import { ah } from '../lib/http';
import { COOKIE_NAME, verifySession } from '../lib/jwt';
import { AuthUser, Role } from '../lib/roles';
import { loadAuthUser } from '../services/auth.service';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { user?: AuthUser } }
}
const unauth = () => new AppError(401, 'UNAUTHENTICATED', 'Session expired or invalid');

async function authenticate(token: string | undefined): Promise<AuthUser> {
  if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  let p: { sub: string; tv: number };
  try { p = verifySession(token); } catch { throw unauth(); }
  const u = await loadAuthUser(p.sub);
  if (!u || u.status !== 'ACTIVE' || u.tokenVersion !== p.tv) throw unauth();
  return u;
}

/** For endpoints a user with a pending password change / MFA setup must still reach. */
export const requireAuthLoose: RequestHandler = ah(async (req, _res, next) => { req.user = await authenticate(req.cookies?.[COOKIE_NAME]); next(); });

export const requireAuth: RequestHandler = ah(async (req, _res, next) => {
  const u = (req.user = await authenticate(req.cookies?.[COOKIE_NAME]));
  if (u.mustChangePassword) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your password to continue');
  if (env.requireMfa && (u.role === 'SUPER_ADMIN' || u.role === 'STATE_ADMIN') && !u.mfaEnabled) throw new AppError(403, 'MFA_SETUP_REQUIRED', 'Set up multi-factor authentication to continue');
  next();
});

export const requireRole = (...roles: Role[]): RequestHandler => (req, _res, next) =>
  req.user && roles.includes(req.user.role) ? next() : next(new AppError(403, 'FORBIDDEN', 'You do not have permission'));
