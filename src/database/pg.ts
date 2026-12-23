import { Pool, PoolClient, PoolConfig, types } from 'pg';
import { Db, Scope } from './types';

// bigint / numeric come back as numbers, DATE as 'YYYY-MM-DD' text (no timezone surprises).
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1700, (v) => Number(v));
types.setTypeParser(1082, (v) => v);

const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mapRow = (r: Record<string, any>) => { const o: Record<string, any> = {}; for (const k of Object.keys(r)) o[camel(k)] = r[k]; return o; };

/** Converts "?" placeholders to $1, $2 ... (ignores "?" inside quoted text). */
export function numberPlaceholders(sql: string): string {
  let n = 0, out = '', q = false;
  for (const ch of sql) {
    if (ch === "'") q = !q;
    out += ch === '?' && !q ? `$${++n}` : ch;
  }
  return out;
}

export function poolConfig(url: string, ssl: { disable?: boolean; strict?: boolean }, max: number): PoolConfig {
  let cs = url;
  try { const u = new URL(url); ['sslmode', 'uselibpqcompat', 'channel_binding'].forEach((k) => u.searchParams.delete(k)); cs = u.toString(); } catch { /* keep as is */ }
  const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
  return { connectionString: cs, max, idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000, statement_timeout: 60000,
    ssl: ssl.disable || local ? false : { rejectUnauthorized: ssl.strict !== false } };
}

type Q = { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }> };
const run = async (q: Q, sql: string, params: unknown[] = []) => q.query(numberPlaceholders(sql), params);
const setScope = (c: PoolClient, s: Scope) => c.query("SELECT set_config('app.state_id', $1, true), set_config('app.aggregate', $2, true)", [s.stateId ?? '', s.aggregate ? 'on' : 'off']);

/**
 * Database handle. With a scope, every statement runs in a transaction that first sets the
 * Row-Level-Security variables, so the database itself only exposes that state's rows.
 */
export function createDb(pool: Pool, scope?: Scope): Db {
  const scoped = !!scope;
  const txDb = (c: PoolClient): Db => ({
    query: async (sql, params) => (await run(c, sql, params)).rows.map(mapRow) as never,
    exec: async (sql, params) => ({ affectedRows: (await run(c, sql, params)).rowCount ?? 0 }),
    transaction: () => { throw new Error('Nested transactions are not supported'); },
  });
  const withTx = async <T>(fn: (c: PoolClient) => Promise<T>): Promise<T> => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      if (scoped) await setScope(c, scope!);
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  };
  return {
    query: async (sql, params) => {
      const rows = scoped ? await withTx(async (c) => (await run(c, sql, params)).rows) : (await run(pool, sql, params)).rows;
      return rows.map(mapRow) as never;
    },
    exec: async (sql, params) => ({ affectedRows: ((scoped ? await withTx((c) => run(c, sql, params)) : await run(pool, sql, params)).rowCount) ?? 0 }),
    transaction: (fn) => withTx((c) => fn(txDb(c))),
  };
}
