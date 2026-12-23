import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';

export const SQL_DIR = path.resolve(__dirname, '../../sql');
export interface MigrationResult { applied: string[]; skipped: string[] }

/** Applies pending numbered .sql files in order, under an advisory lock so two instances cannot collide. */
export async function runMigrations(pool: Pool, dir = SQL_DIR, dryRun = false): Promise<MigrationResult> {
  const files = fs.readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  const c = await pool.connect();
  const result: MigrationResult = { applied: [], skipped: [] };
  try {
    await c.query('SELECT pg_advisory_lock(7272701)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, description text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await c.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version as string));
    for (const f of files) {
      const version = f.slice(0, 3);
      if (done.has(version)) { result.skipped.push(version); continue; }
      if (!dryRun) {
        try {
          await c.query('BEGIN');
          await c.query(fs.readFileSync(path.join(dir, f), 'utf8'));
          await c.query('INSERT INTO schema_migrations (version, description) VALUES ($1, $2)', [version, f]);
          await c.query('COMMIT');
        } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw new Error(`Migration ${f} failed: ${(e as Error).message}`); }
      }
      result.applied.push(version);
    }
  } finally {
    await c.query('SELECT pg_advisory_unlock(7272701)').catch(() => undefined);
    c.release();
  }
  return result;
}
export const latestVersion = (dir = SQL_DIR) => fs.readdirSync(dir).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort().pop()?.slice(0, 3) ?? '000';
