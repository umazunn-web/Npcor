import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { AuthUser } from './roles';

export const COOKIE_NAME = 'npcms_session';
export const signSession = (u: AuthUser) => jwt.sign({ sub: u.id, tv: u.tokenVersion }, env.JWT_SECRET, { expiresIn: `${env.SESSION_HOURS}h`, issuer: 'npcms' });
export const verifySession = (t: string) => jwt.verify(t, env.JWT_SECRET, { issuer: 'npcms' }) as { sub: string; tv: number };
