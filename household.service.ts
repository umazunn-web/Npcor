import { randomUUID } from 'crypto';
import { z } from 'zod';
import { Db } from '../database/types';
import { nextCounter } from '../lib/counter';
import { AppError } from '../lib/errors';
import { AuthUser } from '../lib/roles';
import { auditState } from './audit';
import { householdScope, tenantDb } from './tenantAccess';

const s = (n: number) => z.string().trim().max(n);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const housingSchema = z.object({ dwellingType: s(40), occupancy: s(40), rooms: z.number().int().min(0).max(100), drinkingWater: s(60), toiletFacility: s(60), electricity: z.boolean(), cookingFuel: s(60), tenure: s(40) }).partial();
const core = { householdType: s(40), headName: s(160).min(2), registrationDate: date, community: s(120), street: s(160), buildingNumber: s(30), expectedMembers: z.number().int().min(1).max(100) };
export const createHouseholdSchema = z.object({ ...core, housing: housingSchema.optional() }).partial({ householdType: true, registrationDate: true, community: true, street: true, buildingNumber: true, expectedMembers: true });
export const patchHouseholdSchema = z.object({ ...core, housing: housingSchema.optional(), expectedVersion: z.number().int().optional() }).partial();

const FIELDS = { householdType: 'household_type', headName: 'head_name', registrationDate: 'registration_date', community: 'community', street: 'street', buildingNumber: 'building_number', expectedMembers: 'expected_members' } as const;
const HOUSING = { dwellingType: 'dwelling_type', occupancy: 'occupancy', rooms: 'rooms', drinkingWater: 'drinking_water', toiletFacility: 'toilet_facility', electricity: 'electricity', cookingFuel: 'cooking_fuel', tenure: 'tenure' } as const;
const EDITABLE = ['DRAFT', 'CORRECTION_REQUIRED'];

/* eslint-disable @typescript-eslint/no-explicit-any */
const nf = () => new AppError(404, 'NOT_FOUND', 'Household not found');
const uuidOk = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

async function findDuplicates(db: Db, ea: string, headName: string, building: string | null | undefined, exceptId: string) {
  return db.query(`SELECT id, household_code, head_name, building_number, status FROM household WHERE enumeration_area_id = ? AND lower(head_name) = lower(?) AND id <> ?
    ${building ? 'AND building_number = ?' : ''} LIMIT 5`, [ea, headName, exceptId, ...(building ? [building] : [])]);
}

export async function getHousehold(u: AuthUser, id: string) {
  if (!uuidOk(id)) throw nf();
  const db = await tenantDb(u); const sc = householdScope(u);
  const h = (await db.query<any>(`SELECT h.* FROM household h WHERE h.id = ? AND ${sc.sql}`, [id, ...sc.params]))[0];
  if (!h) throw nf();
  const housing = (await db.query<any>('SELECT * FROM housing_characteristic WHERE household_id = ?', [id]))[0] ?? null;
  const personCount = Number((await db.query<any>('SELECT COUNT(*) AS c FROM person WHERE household_id = ?', [id]))[0].c);
  const lastReview = (await db.query<any>("SELECT decision, reason, created_at FROM verification_record WHERE target_type = 'HOUSEHOLD' AND target_id = ? ORDER BY created_at DESC LIMIT 1", [id]))[0] ?? null;
  return { ...h, housing, personCount, lastReview };
}

export async function listHouseholds(u: AuthUser, q: { status?: string; search?: string; offset: number; pageSize: number }) {
  const db = await tenantDb(u); const sc = householdScope(u);
  let where = sc.sql; const params: unknown[] = [...sc.params];
  if (q.status) { where += ' AND h.status = ?'; params.push(q.status); }
  if (q.search) { where += ' AND (h.household_code ILIKE ? OR h.head_name ILIKE ?)'; const l = `%${q.search.replace(/[%_\\]/g, '')}%`; params.push(l, l); }
  const total = Number((await db.query<any>(`SELECT COUNT(*) AS c FROM household h WHERE ${where}`, params))[0].c);
  const items = await db.query(`SELECT h.id, h.household_code, h.head_name, h.status, h.version, h.registration_date, h.community, h.street, h.expected_members, h.created_at,
    (SELECT COUNT(*) FROM person p WHERE p.household_id = h.id) AS person_count FROM household h WHERE ${where} ORDER BY h.created_at DESC LIMIT ? OFFSET ?`, [...params, q.pageSize, q.offset]);
  return { items, total };
}

async function upsertHousing(tx: Db, householdId: string, stateId: string, housing: Record<string, unknown> | undefined) {
  if (!housing) return;
  const keys = (Object.keys(HOUSING) as (keyof typeof HOUSING)[]).filter((k) => housing[k] !== undefined);
  if (!keys.length) return;
  const cols = keys.map((k) => HOUSING[k]);
  await tx.exec(`INSERT INTO housing_characteristic (household_id, state_id, ${cols.join(',')}) VALUES (?,?,${cols.map(() => '?').join(',')})
    ON CONFLICT (household_id) DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}, updated_at = now()`, [householdId, stateId, ...keys.map((k) => housing[k] as unknown)]);
}

export async function createHousehold(u: AuthUser, b: z.infer<typeof createHouseholdSchema>) {
  if (!u.enumerationAreaId || !u.lgaId || !u.wardId || !u.stateCode || !u.stateId) throw new AppError(409, 'NO_AREA_ASSIGNED', 'You have no assigned enumeration area');
  const db = await tenantDb(u); const id = randomUUID();
  await db.transaction(async (tx) => {
    const n = await nextCounter(tx, `household:${u.stateCode}`);
    const code = `${u.stateCode}-${String(n).padStart(6, '0')}`;
    await tx.exec(`INSERT INTO household (id, household_code, state_id, lga_id, ward_id, enumeration_area_id, community, street, building_number, household_type, head_name, expected_members, registration_date, created_by_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,COALESCE(CAST(? AS date), CURRENT_DATE),?)`,
      [id, code, u.stateId, u.lgaId, u.wardId, u.enumerationAreaId, b.community ?? null, b.street ?? null, b.buildingNumber ?? null, b.householdType ?? null, b.headName, b.expectedMembers ?? null, b.registrationDate ?? null, u.id]);
    await upsertHousing(tx, id, u.stateId!, b.housing);
    await auditState(tx, { actorUserId: u.id, stateId: u.stateId!, action: 'HOUSEHOLD_CREATED', entityType: 'Household', entityId: id });
  });
  return { household: await getHousehold(u, id), duplicateSuggestions: await findDuplicates(db, u.enumerationAreaId, b.headName!, b.buildingNumber, id) };
}

export async function patchHousehold(u: AuthUser, id: string, b: z.infer<typeof patchHouseholdSchema>) {
  if (!uuidOk(id)) throw nf();
  const db = await tenantDb(u);
  await db.transaction(async (tx) => {
    const h = (await tx.query<any>('SELECT id, created_by_id, status, version FROM household WHERE id = ? FOR UPDATE', [id]))[0];
    if (!h || h.createdById !== u.id) throw nf();
    if (!EDITABLE.includes(h.status)) throw new AppError(409, 'NOT_EDITABLE', 'This record can no longer be edited');
    if (b.expectedVersion !== undefined && b.expectedVersion !== h.version) throw new AppError(409, 'VERSION_CONFLICT', 'The record was changed elsewhere. Reload and try again.');
    const keys = (Object.keys(FIELDS) as (keyof typeof FIELDS)[]).filter((k) => (b as any)[k] !== undefined);
    await tx.exec(`UPDATE household SET ${[...keys.map((k) => `${FIELDS[k]} = ?`), 'version = version + 1', 'updated_at = now()'].join(', ')} WHERE id = ?`, [...keys.map((k) => (b as any)[k]), id]);
    await upsertHousing(tx, id, u.stateId!, b.housing);
    await auditState(tx, { actorUserId: u.id, stateId: u.stateId!, action: 'HOUSEHOLD_UPDATED', entityType: 'Household', entityId: id });
  });
  const household = await getHousehold(u, id);
  return { household, duplicateSuggestions: await findDuplicates(db, household.enumerationAreaId, household.headName, household.buildingNumber, id) };
}

export async function missingForSubmit(db: Db, id: string) {
  const h = (await db.query<any>('SELECT * FROM household WHERE id = ?', [id]))[0];
  const g = (await db.query<any>('SELECT * FROM housing_characteristic WHERE household_id = ?', [id]))[0] ?? {};
  const persons = await db.query<any>('SELECT relationship_to_head FROM person WHERE household_id = ?', [id]);
  const miss: { field: string; message: string }[] = [];
  const need = (ok: boolean, field: string) => { if (!ok) miss.push({ field, message: 'required' }); };
  need(!!h.headName, 'headName'); need(!!h.householdType, 'householdType'); need(!!h.registrationDate, 'registrationDate');
  need(!!(h.community || h.street), 'community'); need(h.expectedMembers != null, 'expectedMembers');
  for (const k of ['dwellingType', 'occupancy', 'drinkingWater', 'toiletFacility', 'cookingFuel', 'tenure']) need(!!g[k], `housing.${k}`);
  need(g.rooms != null, 'housing.rooms'); need(g.electricity != null, 'housing.electricity');
  need(persons.length >= 1, 'persons');
  need(persons.filter((p: any) => p.relationshipToHead === 'HEAD').length === 1, 'persons.head');
  return miss;
}

export async function submitHousehold(u: AuthUser, id: string) {
  if (!uuidOk(id)) throw nf();
  const db = await tenantDb(u);
  await db.transaction(async (tx) => {
    const h = (await tx.query<any>('SELECT id, created_by_id, status, version FROM household WHERE id = ? FOR UPDATE', [id]))[0];
    if (!h || h.createdById !== u.id) throw nf();
    if (!EDITABLE.includes(h.status)) throw new AppError(409, 'NOT_EDITABLE', 'This record was already submitted');
    const miss = await missingForSubmit(tx, id);
    if (miss.length) throw new AppError(422, 'INCOMPLETE_RECORD', 'Mandatory information is missing', miss);
    const v = h.version + 1;
    await tx.exec("UPDATE household SET status = 'SUBMITTED', version = ?, updated_at = now() WHERE id = ?", [v, id]);
    await tx.exec("UPDATE person SET status = 'SUBMITTED', version = version + 1, updated_at = now() WHERE household_id = ? AND status IN ('DRAFT','CORRECTION_REQUIRED')", [id]);
    await tx.exec("INSERT INTO registration_submission (household_id, state_id, submitted_by_id, record_version, status) VALUES (?,?,?,?, 'SUBMITTED')", [id, u.stateId, u.id, v]);
    await auditState(tx, { actorUserId: u.id, stateId: u.stateId!, action: 'HOUSEHOLD_SUBMITTED', entityType: 'Household', entityId: id, metadata: { version: v } });
  });
  return getHousehold(u, id);
}
