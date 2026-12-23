import { Pool } from 'pg';
import { env } from '../config/env';
import { AppError } from '../lib/errors';
import { createDb, poolConfig } from './pg';
import { Db } from './types';

export const dbConfigured = () => Boolean(env.DATABASE_URL);

let pool: Pool | null = null;
export function getPool(): Pool {
  if (!env.DATABASE_URL) throw new AppError(503, 'DB_NOT_CONFIGURED', 'The database is not configured');
  if (!pool) {
    pool = new Pool(poolConfig(env.DATABASE_URL, { disable: (env.DATABASE_SSL ?? '').toLowerCase() === 'disable', strict: env.DATABASE_SSL_STRICT !== '0' }, env.DB_POOL_MAX));
    pool.on('error', (e) => console.error('database pool error:', e.message));
  }
  return pool;
}
/** Tables without row-level security: users, geography, counters, audit. */
export const getDb = (): Db => createDb(getPool());
/** A handle that can only see ONE state's census records (enforced by PostgreSQL Row-Level Security). */
export const scopedDb = (stateId: string): Db => createDb(getPool(), { stateId });
/** Read-only totals across all states, for national dashboards. Writes are refused by the database. */
export const aggregateDb = (): Db => createDb(getPool(), { aggregate: true });
export async function closePool() { if (pool) { await pool.end(); pool = null; } }
/** Tests only. */
export function _useTestPool(p: Pool | null) { pool = p; }
