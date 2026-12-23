import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { z } from 'zod';
import { INITIAL_ADMIN } from './initialAdmin';

const bool = (d: 'true' | 'false') => z.enum(['true', 'false']).default(d);
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(10000),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters').optional(),
  // One PostgreSQL database for national, state and LGA data (Prisma Postgres, Neon, Render Postgres ...).
  DATABASE_URL: z.string().optional(),
  DATABASE_SSL: z.string().optional(),          // "disable" for a local Postgres
  DATABASE_SSL_STRICT: z.string().optional(),   // "0" to accept a certificate that cannot be verified
  DB_POOL_MAX: z.coerce.number().min(1).max(30).default(8),
  AUTO_MIGRATE: bool('true'),
  ORG_CODE: z.string().regex(/^[A-Za-z0-9]{2,8}$/).default('NPC'),
  REQUIRE_MFA_FOR_PRIVILEGED: bool('false'),
  BCRYPT_COST: z.coerce.number().min(4).max(14).default(12),
  SESSION_HOURS: z.coerce.number().min(1).max(72).default(8),
  FRONTEND_ORIGINS: z.string().optional(),
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('none'),
  COOKIE_DOMAIN: z.string().optional().transform((v) => (v ? v : undefined)),
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().optional(),
  BOOTSTRAP_ADMIN_NAME: z.string().optional(),
  BOOTSTRAP_ADMIN_PASSWORD_HASH: z.string().startsWith('$2').optional(),
  GM_EMAIL: z.string().email().optional(),
  GM_PASSWORD: z.string().min(8).optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
const d = parsed.data;
if (d.DATABASE_URL && /^prisma(\+postgres)?:\/\//i.test(d.DATABASE_URL)) {
  console.error('DATABASE_URL must be the DIRECT connection string that starts with postgres:// (not prisma+postgres://).');
  process.exit(1);
}
if (!d.JWT_SECRET) console.warn('JWT_SECRET not set: using a random per-start secret. Everyone is signed out whenever the server restarts, and MFA is unavailable.');
if (!d.FRONTEND_ORIGINS) console.warn('FRONTEND_ORIGINS not set: accepting requests from any origin. Set it once your frontend domain is final.');

const jwtSecret = d.JWT_SECRET ?? crypto.randomBytes(48).toString('hex');
export const env = {
  ...d,
  JWT_SECRET: jwtSecret,
  // Key that protects MFA secrets stored in the database. Only available when JWT_SECRET is fixed.
  dataKeyHex: d.JWT_SECRET ? crypto.createHash('sha256').update(`npcms-data-key:${d.JWT_SECRET}`).digest('hex') : null,
  anyOrigin: !d.FRONTEND_ORIGINS,
  requireMfa: d.REQUIRE_MFA_FOR_PRIVILEGED === 'true',
  autoMigrate: d.AUTO_MIGRATE === 'true',
  isProd: d.NODE_ENV === 'production',
  origins: (d.FRONTEND_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  bootstrap: {
    email: (d.BOOTSTRAP_ADMIN_EMAIL ?? d.GM_EMAIL ?? INITIAL_ADMIN.email).toLowerCase(),
    fullName: d.BOOTSTRAP_ADMIN_NAME ?? INITIAL_ADMIN.fullName,
    passwordHash: d.BOOTSTRAP_ADMIN_PASSWORD_HASH ?? (d.GM_PASSWORD ? bcrypt.hashSync(d.GM_PASSWORD, d.BCRYPT_COST) : INITIAL_ADMIN.passwordHash),
  },
};
