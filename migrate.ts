// npm run migrate [-- --dry-run]   (reads DATABASE_URL; also runs automatically at server start unless AUTO_MIGRATE=false)
import { Pool } from 'pg';
import { runMigrations } from '../src/database/migrate';
import { poolConfig } from '../src/database/pg';

(async () => {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('Set DATABASE_URL first.'); process.exit(1); }
  const pool = new Pool(poolConfig(url, { disable: process.env.DATABASE_SSL === 'disable', strict: process.env.DATABASE_SSL_STRICT !== '0' }, 2));
  try { console.log(await runMigrations(pool, undefined, process.argv.includes('--dry-run'))); } finally { await pool.end(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
