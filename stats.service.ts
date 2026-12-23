import { aggregateDb, getDb } from '../database';
import { Db } from '../database/types';
import { AuthUser } from '../lib/roles';
import { chainOf } from './geography.service';
import { householdScope, tenantDb } from './tenantAccess';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Scope = { sql: string; params: unknown[] };
export const AGE = `COALESCE(date_part('year', age(CURRENT_DATE, p.date_of_birth))::int, p.estimated_age_years)`;
const n = (v: unknown) => Number(v ?? 0);
export const BUCKETS = ['DRAFT', 'SUBMITTED', 'VERIFIED', 'REJECTED'] as const;
const hBucket = `CASE WHEN h.status IN ('DRAFT','CORRECTION_REQUIRED') THEN 'DRAFT' WHEN h.status IN ('SUBMITTED','UNDER_REVIEW') THEN 'SUBMITTED' WHEN h.status = 'VERIFIED' THEN 'VERIFIED' ELSE 'REJECTED' END`;
const pBucket = hBucket.replace(/h\.status/g, 'p.status');

export interface Snapshot {
  households: Record<string, number> & { byStatus: Record<string, number> };
  persons: Record<string, { total: number; male: number; female: number; children: number }>;
}

/** Counts for any scope. Draft, submitted and verified are always kept apart. */
export async function snapshot(db: Db, sc: Scope): Promise<Snapshot> {
  const hs = await db.query<any>(`SELECT h.status, ${hBucket} AS bucket, COUNT(*) AS c FROM household h WHERE ${sc.sql} GROUP BY h.status, bucket`, sc.params);
  const households: any = { DRAFT: 0, SUBMITTED: 0, VERIFIED: 0, REJECTED: 0, byStatus: {} };
  for (const r of hs) { households[r.bucket] += n(r.c); households.byStatus[r.status] = n(r.c); }
  const ps = await db.query<any>(`SELECT ${pBucket} AS bucket, COUNT(*) AS total, COUNT(*) FILTER (WHERE p.sex = 'MALE') AS male, COUNT(*) FILTER (WHERE p.sex = 'FEMALE') AS female,
    COUNT(*) FILTER (WHERE ${AGE} < 18) AS children FROM person p JOIN household h ON h.id = p.household_id WHERE ${sc.sql} GROUP BY bucket`, sc.params);
  const persons: any = Object.fromEntries(BUCKETS.map((b) => [b, { total: 0, male: 0, female: 0, children: 0 }]));
  for (const r of ps) persons[r.bucket] = { total: n(r.total), male: n(r.male), female: n(r.female), children: n(r.children) };
  return { households, persons };
}
const sumP = (s: Snapshot, f: 'total' | 'male' | 'female' | 'children') => s.persons.DRAFT[f] + s.persons.SUBMITTED[f] + s.persons.VERIFIED[f];

async function daily(db: Db, sc: Scope) {
  return (await db.query<any>(`SELECT h.created_at::date AS day, COUNT(*) AS households FROM household h WHERE ${sc.sql} AND h.created_at >= CURRENT_DATE - 13 GROUP BY day ORDER BY day`, sc.params))
    .map((r) => ({ day: String(r.day).slice(0, 10), households: n(r.households) }));
}
async function byUnit(db: Db, sc: Scope, col: 'lga_id' | 'ward_id' | 'enumeration_area_id' | 'created_by_id') {
  const rows = await db.query<any>(`SELECT h.${col} AS unit_id, COUNT(*) AS households,
    COUNT(*) FILTER (WHERE h.status = 'VERIFIED') AS verified, COUNT(*) FILTER (WHERE h.status IN ('SUBMITTED','UNDER_REVIEW')) AS pending,
    COUNT(*) FILTER (WHERE h.status = 'REJECTED') AS rejected, COUNT(*) FILTER (WHERE h.status = 'CORRECTION_REQUIRED') AS corrections, COUNT(*) FILTER (WHERE h.status = 'DRAFT') AS drafts,
    COALESCE(SUM((SELECT COUNT(*) FROM person p WHERE p.household_id = h.id)), 0) AS persons FROM household h WHERE ${sc.sql} GROUP BY h.${col}`, sc.params);
  return new Map(rows.map((r) => [r.unitId, { households: n(r.households), persons: n(r.persons), verified: n(r.verified), pending: n(r.pending), rejected: n(r.rejected), corrections: n(r.corrections), drafts: n(r.drafts) }]));
}
const zero = { households: 0, persons: 0, verified: 0, pending: 0, rejected: 0, corrections: 0, drafts: 0 };
async function staffCount(where: string, params: unknown[], role: string) {
  return n((await getDb().query<any>(`SELECT COUNT(*) AS c FROM user_assignment a JOIN app_user u ON u.id = a.user_id WHERE a.status = 'ACTIVE' AND u.status = 'ACTIVE' AND a.role_code = ? AND ${where}`, [role, ...params]))[0].c);
}
async function pendingList(db: Db, sc: Scope) {
  return db.query<any>(`SELECT h.id, h.household_code, h.head_name, h.status, h.updated_at FROM household h WHERE ${sc.sql} AND h.status IN ('SUBMITTED','UNDER_REVIEW') ORDER BY h.updated_at LIMIT 8`, sc.params);
}
async function enumeratorRows(db: Db, sc: Scope, whereMaster: string, mParams: unknown[]) {
  const stats = await byUnit(db, sc, 'created_by_id');
  const staff = await getDb().query<any>(`SELECT u.id, u.full_name, u.staff_id, e.code AS area_code FROM user_assignment a JOIN app_user u ON u.id = a.user_id LEFT JOIN enumeration_area e ON e.id = a.enumeration_area_id
    WHERE a.status = 'ACTIVE' AND a.role_code = 'ENUMERATOR' AND ${whereMaster} ORDER BY u.full_name`, mParams);
  return staff.map((s) => ({ id: s.id, name: s.fullName, staffId: s.staffId, areaCode: s.areaCode, ...(stats.get(s.id) ?? zero) }));
}
const totalsOf = (snap: Snapshot) => ({ persons: sumP(snap, 'total'), male: sumP(snap, 'male'), female: sumP(snap, 'female'), children: sumP(snap, 'children') });

export async function stateDashboard(u: AuthUser) {
  const db = await tenantDb(u); const sc = householdScope(u); const snap = await snapshot(db, sc); const per = await byUnit(db, sc, 'lga_id');
  const lgas = (await getDb().query<any>('SELECT id, name FROM lga WHERE state_id = ? ORDER BY name', [u.stateId])).map((l) => ({ id: l.id, name: l.name, ...(per.get(l.id) ?? zero) }));
  return { scope: { state: u.stateSlug }, snapshot: snap, totals: totalsOf(snap), lgaCount: lgas.length, lgas, activeEnumerators: await staffCount('a.state_id = ?', [u.stateId], 'ENUMERATOR'),
    enumerators: (await enumeratorRows(db, sc, 'a.state_id = ?', [u.stateId])).sort((a, b) => b.households - a.households).slice(0, 10),
    pending: await pendingList(db, sc), daily: await daily(db, sc), updatedAt: new Date().toISOString() };
}
export async function lgaDashboard(u: AuthUser) {
  const db = await tenantDb(u); const sc = householdScope(u); const snap = await snapshot(db, sc); const per = await byUnit(db, sc, 'ward_id');
  const wards = (await getDb().query<any>('SELECT id, name FROM ward WHERE lga_id = ? ORDER BY name', [u.lgaId])).map((w) => ({ id: w.id, name: w.name, ...(per.get(w.id) ?? zero) }));
  return { snapshot: snap, totals: totalsOf(snap), wards, activeWards: wards.filter((w) => w.households > 0).length, assignedEnumerators: await staffCount('a.lga_id = ?', [u.lgaId], 'ENUMERATOR'),
    enumerators: await enumeratorRows(db, sc, 'a.lga_id = ?', [u.lgaId]), pending: await pendingList(db, sc), daily: await daily(db, sc), updatedAt: new Date().toISOString() };
}
export async function wardDashboard(u: AuthUser) {
  const db = await tenantDb(u); const sc = householdScope(u); const snap = await snapshot(db, sc); const per = await byUnit(db, sc, 'enumeration_area_id');
  const areas = (await getDb().query<any>('SELECT id, code, name FROM enumeration_area WHERE ward_id = ? ORDER BY code', [u.wardId])).map((e) => ({ id: e.id, code: e.code, ...(per.get(e.id) ?? zero) }));
  return { snapshot: snap, totals: { persons: sumP(snap, 'total') }, assignedHouseholds: Object.values(snap.households.byStatus).reduce((a, b) => a + b, 0),
    areas, coverage: { covered: areas.filter((a) => a.households > 0).length, total: areas.length },
    enumerators: await enumeratorRows(db, sc, 'a.ward_id = ?', [u.wardId]), pending: await pendingList(db, sc), updatedAt: new Date().toISOString() };
}
export async function enumeratorDashboard(u: AuthUser) {
  const db = await tenantDb(u); const sc = householdScope(u); const snap = await snapshot(db, sc);
  const assignment = u.enumerationAreaId ? await chainOf('ea', u.enumerationAreaId) : null;
  const recent = await db.query<any>(`SELECT h.id, h.household_code, h.head_name, h.status, h.updated_at FROM household h WHERE ${sc.sql} ORDER BY h.updated_at DESC LIMIT 6`, sc.params);
  const corrections = await db.query<any>(`SELECT h.id, h.household_code, h.head_name FROM household h WHERE ${sc.sql} AND h.status = 'CORRECTION_REQUIRED' ORDER BY h.updated_at DESC LIMIT 10`, sc.params);
  const bs = snap.households.byStatus;
  return { assignment, snapshot: snap, counts: { households: Object.values(bs).reduce((a, b) => a + b, 0), persons: sumP(snap, 'total') + snap.persons.REJECTED.total,
    drafts: bs.DRAFT ?? 0, submitted: (bs.SUBMITTED ?? 0) + (bs.UNDER_REVIEW ?? 0), corrections: bs.CORRECTION_REQUIRED ?? 0, approved: bs.VERIFIED ?? 0 }, recent, corrections, updatedAt: new Date().toISOString() };
}

/* ---------- National: counts only, computed live in a read-only aggregate scope ---------- */
export const suppress = (v: number) => (v > 0 && v < 5 ? null : v);

/** Per-state totals as metric rows (same shape the dashboards and reports already use). No names, no person fields. */
export async function aggregateRows() {
  const db = aggregateDb();
  const hs = await db.query<any>(`SELECT h.state_id, ${hBucket} AS bucket, COUNT(*) AS c FROM household h GROUP BY h.state_id, bucket`);
  const ps = await db.query<any>(`SELECT p.state_id, ${pBucket} AS bucket, COUNT(*) AS total, COUNT(*) FILTER (WHERE p.sex = 'MALE') AS male, COUNT(*) FILTER (WHERE p.sex = 'FEMALE') AS female,
    COUNT(*) FILTER (WHERE ${AGE} < 18) AS children FROM person p GROUP BY p.state_id, bucket`);
  const present = new Set([...hs, ...ps].map((r) => r.stateId));
  if (!present.size) return [];
  const states = (await getDb().query<any>('SELECT id, name, slug, trim(code) AS code FROM state ORDER BY name')).filter((s) => present.has(s.id));
  const now = new Date().toISOString(); const out: any[] = [];
  for (const s of states) {
    const h = (b: string) => n(hs.find((r) => r.stateId === s.id && r.bucket === b)?.c);
    const p = (b: string) => ps.find((r) => r.stateId === s.id && r.bucket === b) ?? {};
    const push = (metric: string, dataStatus: string, value: number) => out.push({ stateId: s.id, name: s.name, slug: s.slug, code: s.code, metric, dataStatus, value, refreshedAt: now });
    for (const b of ['DRAFT', 'SUBMITTED', 'VERIFIED']) { push('households', b, h(b)); push('persons', b, n(p(b).total)); push('persons_male', b, n(p(b).male)); push('persons_female', b, n(p(b).female)); push('persons_children', b, n(p(b).children)); }
    push('households_rejected', 'SUBMITTED', h('REJECTED')); push('persons_rejected', 'SUBMITTED', n(p('REJECTED').total));
  }
  return out;
}

export async function nationalDashboard() {
  const rows = await aggregateRows();
  const states = new Map<string, any>(); let refreshedAt: string | null = null; const totals: Record<string, number> = {};
  for (const r of rows) {
    const s = states.get(r.stateId) ?? { id: r.stateId, name: r.name, slug: r.slug, code: r.code, m: {} as Record<string, number> };
    s.m[`${r.metric}:${r.dataStatus}`] = n(r.value); states.set(r.stateId, s);
    totals[`${r.metric}:${r.dataStatus}`] = (totals[`${r.metric}:${r.dataStatus}`] ?? 0) + n(r.value);
    if (!refreshedAt || r.refreshedAt > refreshedAt) refreshedAt = r.refreshedAt;
  }
  const g = (m: Record<string, number>, k: string) => m[k] ?? 0;
  const table = [...states.values()].map((s) => ({ id: s.id, name: s.name, slug: s.slug,
    households: suppress(g(s.m, 'households:VERIFIED') + g(s.m, 'households:SUBMITTED') + g(s.m, 'households:DRAFT')),
    persons: suppress(g(s.m, 'persons:VERIFIED') + g(s.m, 'persons:SUBMITTED') + g(s.m, 'persons:DRAFT')),
    verifiedPersons: suppress(g(s.m, 'persons:VERIFIED')), pendingHouseholds: suppress(g(s.m, 'households:SUBMITTED')) }));
  const sumAll = (metric: string) => ['DRAFT', 'SUBMITTED', 'VERIFIED'].reduce((a, b) => a + (totals[`${metric}:${b}`] ?? 0), 0);
  return { empty: rows.length === 0, reportingStates: states.size, refreshedAt,
    totals: { households: sumAll('households'), persons: sumAll('persons'), male: sumAll('persons_male'), female: sumAll('persons_female'), children: sumAll('persons_children'), pendingReview: totals['households:SUBMITTED'] ?? 0,
      verifiedPersons: totals['persons:VERIFIED'] ?? 0, submittedPersons: totals['persons:SUBMITTED'] ?? 0, draftPersons: totals['persons:DRAFT'] ?? 0 },
    states: table.sort((a, b) => (b.persons ?? 0) - (a.persons ?? 0)), published: null };
}
