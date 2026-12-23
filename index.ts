import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import * as auth from '../controllers/auth.controller';
import { requireAuthLoose } from '../middleware/auth';
import adminRoutes, { readiness } from './admin';
import moduleRoutes from './modules';

const router = Router();
const limiter = (max: number, windowMs = 15 * 60 * 1000) => rateLimit({ windowMs, limit: max, standardHeaders: true, legacyHeaders: false,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.', details: [] } } });

router.get('/health', (_req, res) => res.json({ success: true, data: { status: 'ok', service: 'npcms-backend', version: '1.0.0', time: new Date().toISOString() }, message: 'Healthy' }));
router.get('/ready', async (_req, res) => { const r = await readiness(); res.status(r.database === 'error' ? 503 : 200).json({ success: r.database !== 'error', data: r, message: 'Readiness' }); });

router.use(limiter(1500));
router.post('/auth/login', limiter(30), auth.login);
router.post('/auth/logout', auth.logout);
router.get('/auth/me', requireAuthLoose, auth.me);
router.post('/auth/refresh', requireAuthLoose, auth.refresh);
router.post('/auth/change-password', limiter(20), requireAuthLoose, auth.changePassword);
router.post('/auth/mfa/setup', requireAuthLoose, auth.mfaSetup);
router.post('/auth/mfa/enable', limiter(20), requireAuthLoose, auth.mfaEnable);
router.post('/auth/mfa/disable', limiter(20), requireAuthLoose, auth.mfaDisable);

router.use(adminRoutes);
router.use(moduleRoutes);
export default router;
