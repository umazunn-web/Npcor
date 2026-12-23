import { z } from 'zod';
import { getDb } from '../database';
import { AppError } from '../lib/errors';
import { AuthUser } from '../lib/roles';

export interface Chain { stateId: string; stateName: string; stateCode: string; stateSlug: string; lgaId?: string; lgaName?: string; wardId?: string; wardName?: string; eaId?: string; eaCode?: string }
const notFound = () => new AppError(404, 'NOT_FOUND', 'Geographic unit not found');
const uuidOk = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

export async function chainOf(level: 'state' | 'lga' | 'ward' | 'ea', id: string): Promise<Chain> {
  if (!uuidOk(id)) throw notFound();
  const S = 's.id AS state_id, s.name AS state_name, trim(s.code) AS state_code, s.slug AS state_slug';
  const q: Record<string, string> = {
    state: `SELECT ${S} FROM state s WHERE s.id = ?`,
    lga: `SELECT ${S}, l.id AS lga_id, l.name AS lga_name FROM lga l JOIN state s ON s.id = l.state_id WHERE l.id = ?`,
    ward: `SELECT ${S}, l.id AS lga_id, l.name AS lga_name, w.id AS ward_id, w.name AS ward_name FROM ward w JOIN lga l ON l.id = w.lga_id JOIN state s ON s.id = l.state_id WHERE w.id = ?`,
    ea: `SELECT ${S}, l.id AS lga_id, l.name AS lga_name, w.id AS ward_id, w.name AS ward_name, e.id AS ea_id, e.code AS ea_code FROM enumeration_area e JOIN ward w ON w.id = e.ward_id JOIN lga l ON l.id = w.lga_id JOIN state s ON s.id = l.state_id WHERE e.id = ?`,
  };
  const r = (await getDb().query<Chain>(q[level], [id]))[0];
  if (!r) throw notFound();
  return r;
}

/** Does the actor's own area contain this unit? (management scope) */
export function actorCovers(a: AuthUser, c: Chain): boolean {
  switch (a.role) {
    case 'SUPER_ADMIN': return true;
    case 'STATE_ADMIN': return a.stateId === c.stateId;
    case 'LGA_OFFICER': return !!a.lgaId && a.lgaId === c.lgaId;
    case 'WARD_SUPERVISOR': return !!a.wardId && a.wardId === c.wardId;
    default: return false;
  }
}
export const assertCovers = (a: AuthUser, c: Chain) => { if (!actorCovers(a, c)) throw new AppError(403, 'FORBIDDEN_SCOPE', 'Outside your assigned area'); };

function viewScope(a: AuthUser, c: Chain, child: 'lga' | 'ward' | 'ea'): { sql: string; params: unknown[] } {
  const deny = () => { throw new AppError(403, 'FORBIDDEN_SCOPE', 'Outside your assigned area'); };
  if (a.role === 'SUPER_ADMIN') return { sql: '', params: [] };
  if (a.stateId !== c.stateId) deny();
  if (a.role === 'STATE_ADMIN') return { sql: '', params: [] };
  if (child === 'lga') return { sql: ' AND l.id = ?', params: [a.lgaId] };
  if (a.lgaId !== c.lgaId) deny();
  if (a.role === 'LGA_OFFICER') return { sql: '', params: [] };
  if (child === 'ward') return { sql: ' AND w.id = ?', params: [a.wardId] };
  if (a.wardId !== c.wardId) deny();
  if (a.role === 'WARD_SUPERVISOR') return { sql: '', params: [] };
  return { sql: ' AND e.id = ?', params: [a.enumerationAreaId] };
}

export async function listStates(a: AuthUser) {
  const all = a.role === 'SUPER_ADMIN';
  return getDb().query(`SELECT s.id, trim(s.code) AS code, s.name, s.slug, s.is_fct,
    (SELECT COUNT(*) FROM lga l WHERE l.state_id = s.id) AS lga_count,
    (SELECT COUNT(*) FROM user_assignment ua WHERE ua.state_id = s.id AND ua.status = 'ACTIVE') AS staff_count
    FROM state s ${all ? '' : 'WHERE s.id = ?'} ORDER BY s.name`, all ? [] : [a.stateId]);
}
export async function listLgas(a: AuthUser, stateId: string) {
  const c = await chainOf('state', stateId); const f = viewScope(a, c, 'lga');
  return getDb().query(`SELECT l.id, l.name, l.code, (SELECT COUNT(*) FROM ward w WHERE w.lga_id = l.id) AS ward_count FROM lga l WHERE l.state_id = ?${f.sql} ORDER BY l.name`, [stateId, ...f.params]);
}
export async function listWards(a: AuthUser, lgaId: string) {
  const c = await chainOf('lga', lgaId); const f = viewScope(a, c, 'ward');
  return getDb().query(`SELECT w.id, w.name, w.code, (SELECT COUNT(*) FROM enumeration_area e WHERE e.ward_id = w.id) AS area_count FROM ward w JOIN lga l ON l.id = w.lga_id WHERE w.lga_id = ?${f.sql} ORDER BY w.name`, [lgaId, ...f.params]);
}
export async function listAreas(a: AuthUser, wardId: string) {
  const c = await chainOf('ward', wardId); const f = viewScope(a, c, 'ea');
  return getDb().query(`SELECT e.id, e.code, e.name, e.status FROM enumeration_area e JOIN ward w ON w.id = e.ward_id JOIN lga l ON l.id = w.lga_id WHERE e.ward_id = ?${f.sql} ORDER BY e.code`, [wardId, ...f.params]);
}

const nm = z.string().trim().min(2).max(80);
export const createLgaSchema = z.object({ stateId: z.string().uuid(), name: nm, code: z.string().trim().max(20).optional() });
export const createWardSchema = z.object({ lgaId: z.string().uuid(), name: nm, code: z.string().trim().max(20).optional() });
export const createAreaSchema = z.object({ wardId: z.string().uuid(), code: z.string().trim().min(2).max(30), name: z.string().trim().max(120).optional() });
export const importSchema = z.object({ stateId: z.string().uuid(), rows: z.array(z.object({ lga: nm, ward: nm.optional(), areaCode: z.string().trim().min(2).max(30).optional(), areaName: z.string().trim().max(120).optional() })).min(1).max(3000) });

const dupe = (e: unknown) => (e as { code?: string }).code === '23505';
async function insertOrConflict(fn: () => Promise<unknown>) { try { await fn(); } catch (e) { if (dupe(e)) throw new AppError(409, 'ALREADY_EXISTS', 'This item already exists'); throw e; } }
const created = async (sql: string, params: unknown[]) => (await getDb().query<{ id: string }>(sql + ' RETURNING id', params))[0];

export async function createLga(a: AuthUser, b: z.infer<typeof createLgaSchema>) {
  assertCovers(a, await chainOf('state', b.stateId));
  let row: { id: string } | undefined; await insertOrConflict(async () => { row = await created('INSERT INTO lga (state_id, name, code) VALUES (?,?,?)', [b.stateId, b.name, b.code ?? null]); });
  return { id: row!.id, name: b.name };
}
export async function createWard(a: AuthUser, b: z.infer<typeof createWardSchema>) {
  assertCovers(a, await chainOf('lga', b.lgaId));
  let row: { id: string } | undefined; await insertOrConflict(async () => { row = await created('INSERT INTO ward (lga_id, name, code) VALUES (?,?,?)', [b.lgaId, b.name, b.code ?? null]); });
  return { id: row!.id, name: b.name };
}
export async function createArea(a: AuthUser, b: z.infer<typeof createAreaSchema>) {
  assertCovers(a, await chainOf('ward', b.wardId));
  let row: { id: string } | undefined; await insertOrConflict(async () => { row = await created('INSERT INTO enumeration_area (ward_id, code, name) VALUES (?,?,?)', [b.wardId, b.code, b.name ?? null]); });
  return { id: row!.id, code: b.code };
}

/** Bulk import of VERIFIED geography. Existing items are skipped. */
export async function importGeography(a: AuthUser, b: z.infer<typeof importSchema>) {
  assertCovers(a, await chainOf('state', b.stateId));
  const counts = { lgas: 0, wards: 0, areas: 0, skipped: 0 };
  await getDb().transaction(async (tx) => {
    const lgaIds = new Map<string, string>(); const wardIds = new Map<string, string>();
    for (const r of b.rows) {
      let lgaId = lgaIds.get(r.lga.toLowerCase());
      if (!lgaId) {
        const ex = (await tx.query<{ id: string }>('SELECT id FROM lga WHERE state_id = ? AND lower(name) = lower(?)', [b.stateId, r.lga]))[0];
        if (ex) lgaId = ex.id; else { lgaId = (await tx.query<{ id: string }>('INSERT INTO lga (state_id, name) VALUES (?,?) RETURNING id', [b.stateId, r.lga]))[0].id; counts.lgas++; }
        lgaIds.set(r.lga.toLowerCase(), lgaId);
      }
      if (!r.ward) continue;
      const wk = `${lgaId}|${r.ward.toLowerCase()}`;
      let wardId = wardIds.get(wk);
      if (!wardId) {
        const ex = (await tx.query<{ id: string }>('SELECT id FROM ward WHERE lga_id = ? AND lower(name) = lower(?)', [lgaId, r.ward]))[0];
        if (ex) wardId = ex.id; else { wardId = (await tx.query<{ id: string }>('INSERT INTO ward (lga_id, name) VALUES (?,?) RETURNING id', [lgaId, r.ward]))[0].id; counts.wards++; }
        wardIds.set(wk, wardId);
      }
      if (!r.areaCode) continue;
      const res = await tx.exec('INSERT INTO enumeration_area (ward_id, code, name) VALUES (?,?,?) ON CONFLICT DO NOTHING', [wardId, r.areaCode, r.areaName ?? null]);
      if (res.affectedRows) counts.areas++; else counts.skipped++;
    }
  });
  return counts;
}
