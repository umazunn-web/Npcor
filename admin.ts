import { Router } from 'express';
import { aggregateDb, dbConfigured, getDb } from '../database';
import { latestVersion } from '../database/migrate';
import { ah, ok } from '../lib/http';
import { requirePermission } from '../lib/permissions';
import { requireAuth } from '../middleware/auth';

const router = Router();
export async function readiness() {
  if (!dbConfigured()) return { database: 'not_configured' as const };
  try { await getDb().query('SELECT 1'); return { database: 'ok' as const }; } catch { return { database: 'error' as const }; }
}

/** SUPER_ADMIN: database health, migrations, and whether Row-Level Security is really protecting state data. No secrets, no connection details. */
router.get('/admin/database', requireAuth, requirePermission('admin.tenants'), ah(async (_req, res) => {
  if (!dbConfigured()) return ok(res, { configured: false }, 'Database not configured');
  const db = getDb();
  const [{ version }] = await db.query<{ version: string }>('SHOW server_version');
  const role = (await db.query<{ rolsuper: boolean; rolbypassrls: boolean }>('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user'))[0];
  const tbl = (await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'household'"))[0];
  const migrations = (await db.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version')).map((m) => m.version);
  // Functional check: with no scope set, an unscoped connection must see zero census rows even if some exist.
  const visible = Number((await db.query<{ c: number }>('SELECT COUNT(*) AS c FROM household'))[0].c);
  const total = Number((await aggregateDb().query<{ c: number }>('SELECT COUNT(*) AS c FROM household'))[0].c);
  const bypass = !!(role?.rolsuper || role?.rolbypassrls);
  const rlsEffective = bypass ? false : total === 0 ? null : visible === 0;
  const perState = await aggregateDb().query<{ name: string; households: number }>('SELECT s.name, COUNT(h.id) AS households FROM household h JOIN state s ON s.id = h.state_id GROUP BY s.name ORDER BY s.name');
  ok(res, { configured: true, serverVersion: version, migrations, latestMigration: latestVersion(), upToDate: migrations.includes(latestVersion()),
    rowLevelSecurity: { enabled: !!tbl?.relrowsecurity, forced: !!tbl?.relforcerowsecurity, roleBypassesSecurity: bypass, effective: rlsEffective }, states: perState });
}));
export default router;
