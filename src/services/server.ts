import { createApp } from './app';
import { env } from './config/env';
import { dbConfigured, getPool } from './database';
import { runMigrations } from './database/migrate';

async function main() {
  if (dbConfigured() && env.autoMigrate) {
    try {
      const r = await runMigrations(getPool());
      console.log(`Database ready. Migrations applied: ${r.applied.join(', ') || 'none'}; already present: ${r.skipped.length}`);
    } catch (e) { console.error('DATABASE ERROR:', (e as Error).message, '\nThe server will start so you can read this log. Check DATABASE_URL (direct postgres:// string) and DATABASE_SSL_STRICT.'); }
  } else if (!dbConfigured()) console.warn('DATABASE_URL not set: only the built-in first admin can sign in.');
  createApp().listen(env.PORT, '0.0.0.0', () => console.log(`NPCMS backend listening on 0.0.0.0:${env.PORT} (${env.NODE_ENV})`));
}
main();
