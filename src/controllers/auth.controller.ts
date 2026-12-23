import { CookieOptions, Request, Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { ah, ok, parse } from '../lib/http';
import { COOKIE_NAME, signSession } from '../lib/jwt';
import { DASHBOARD_ROUTE, AuthUser } from '../lib/roles';
import * as svc from '../services/auth.service';

const cookieOptions = (): CookieOptions => ({ httpOnly: true, secure: env.isProd || env.COOKIE_SAMESITE === 'none', sameSite: env.COOKIE_SAMESITE, domain: env.COOKIE_DOMAIN, path: '/' });
const setSession = (res: Response, u: AuthUser) => res.cookie(COOKIE_NAME, signSession(u), { ...cookieOptions(), maxAge: env.SESSION_HOURS * 3600 * 1000 });
const payload = (u: AuthUser) => ({ user: u, dashboardRoute: DASHBOARD_ROUTE[u.role], mfaSetupRequired: env.requireMfa && (u.role === 'SUPER_ADMIN' || u.role === 'STATE_ADMIN') && !u.mfaEnabled });

export const login = ah(async (req: Request, res: Response) => {
  const b = parse(z.object({ identifier: z.string().trim().min(3).max(254), password: z.string().min(1).max(200), mfaCode: z.string().regex(/^\d{6}$/).optional() }), req.body);
  const u = await svc.login(b.identifier, b.password, b.mfaCode, req);
  setSession(res, u);
  ok(res, payload(u), 'Login successful');
});
export const logout = (_req: Request, res: Response) => { res.clearCookie(COOKIE_NAME, cookieOptions()); ok(res, {}, 'Logged out'); };
export const me = (req: Request, res: Response) => ok(res, payload(req.user!), 'OK');
export const refresh = (req: Request, res: Response) => { setSession(res, req.user!); ok(res, payload(req.user!), 'Session refreshed'); };
export const changePassword = ah(async (req, res) => {
  const b = parse(z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) }), req.body);
  const u = await svc.changePassword(req.user!, b.currentPassword, b.newPassword, req);
  setSession(res, u);
  ok(res, payload(u), 'Password changed');
});
export const mfaSetup = ah(async (req, res) => ok(res, await svc.mfaSetup(req.user!)));
export const mfaEnable = ah(async (req, res) => {
  const b = parse(z.object({ code: z.string().regex(/^\d{6}$/) }), req.body);
  await svc.mfaEnable(req.user!, b.code, req);
  ok(res, {}, 'MFA enabled');
});
export const mfaDisable = ah(async (req, res) => {
  const b = parse(z.object({ password: z.string().min(1), code: z.string().regex(/^\d{6}$/) }), req.body);
  await svc.mfaDisable(req.user!, b.password, b.code, req);
  ok(res, {}, 'MFA disabled');
});
