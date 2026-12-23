import { z } from 'zod';
import { Db } from '../database/types';
import { AppError } from '../lib/errors';
import { AuthUser } from '../lib/roles';
import { auditState } from './audit';
import { householdScope, tenantDb } from './tenantAccess';

/** PROVISIONAL age rules. Replace with the approved census questionnaire when supplied. */
export const AGE_RULES = { maritalStatus: 12, schoolAttendance: 3, educationLevel: 3, literacy: 6, employmentStatus: 15, occupation: 15, industry: 15 } as const;
export const RELATIONSHIPS = ['HEAD', 'SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'GRANDCHILD', 'OTHER_RELATIVE', 'NON_RELATIVE'] as const;

const o = (n: number) => z.string().trim().max(n).optional();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const personSchema = z.object({
  fullName: z.string().trim().min(2).max(160), sex: z.enum(['MALE', 'FEMALE']), dateOfBirth: date.optional(), estimatedAgeYears: z.number().int().min(0).max(120).optional(),
  relationshipToHead: z.enum(RELATIONSHIPS), maritalStatus: o(40), residenceStatus: o(40), migrationCategory: o(60), literacy: o(40), schoolAttendance: o(40),
  educationLevel: o(60), employmentStatus: o(60), occupation: o(120), industry: o(120),
});
export const patchPersonSchema = personSchema.partial().extend({ expectedVersion: z.number().int().optional() });
const COL = { fullName: 'full_name', sex: 'sex', dateOfBirth: 'date_of_birth', estimatedAgeYears: 'estimated_age_years', relationshipToHead: 'relationship_to_head', maritalStatus: 'marital_status', residenceStatus: 'residence_status',
  migrationCategory: 'migration_category', literacy: 'literacy', schoolAttendance: 'school_attendance', educationLevel: 'education_level', employmentStatus: 'employment_status', occupation: 'occupation', industry: 'industry' } as const;
const KEYS = Object.keys(COL) as (keyof typeof COL)[];
type P = Partial<z.infer<typeof personSchema>>;
/* eslint-disable @typescript-eslint/no-explicit-any */
const uuidOk = (id: string) => /^[0-9a-f-]{36}$/i.test(id);
const nf = (m: string) => new AppError(404, 'NOT_FOUND', m);

export function ageOf(p: { dateOfBirth?: string | null; estimatedAgeYears?: number | null }, today = new Date()): number | null {
  if (p.dateOfBirth) {
    const d = new Date(`${p.dateOfBirth}T00:00:00Z`);
    let a = today.getUTCFullYear() - d.getUTCFullYear();
    if (today.getUTCMonth() < d.getUTCMonth() || (today.getUTCMonth() === d.getUTCMonth() && today.getUTCDate() < d.getUTCDate())) a--;
    return a;
  }
  return p.estimatedAgeYears ?? null;
}

export function validatePerson(p: P) {
  const issues: { path: string; message: string }[] = [];
  if (p.dateOfBirth) {
    const d = new Date(`${p.dateOfBirth}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d > new Date() || d.getUTCFullYear() < 1890) issues.push({ path: 'dateOfBirth', message: 'Date of birth is not valid' });
  }
  if (p.dateOfBirth === undefined && p.estimatedAgeYears === undefined) issues.push({ path: 'estimatedAgeYears', message: 'Give a date of birth or an estimated age' });
  const age = ageOf(p);
  if (age !== null) for (const [f, min] of Object.entries(AGE_RULES)) if ((p as any)[f] && age < min) issues.push({ path: f, message: `Not applicable below age ${min}` });
  if (issues.length) throw new AppError(422, 'NOT_APPLICABLE', 'Some answers do not apply to this age', issues);
}

async function editableHousehold(u: AuthUser, householdId: string, tx: Db) {
  const h = (await tx.query<any>('SELECT id, created_by_id, status FROM household WHERE id = ? FOR UPDATE', [householdId]))[0];
  if (!h || h.createdById !== u.id) throw nf('Household not found');
  if (!['DRAFT', 'CORRECTION_REQUIRED'].includes(h.status)) throw new AppError(409, 'NOT_EDITABLE', 'This household can no longer be edited');
}

export async function listPersons(u: AuthUser, householdId: string) {
  if (!uuidOk(householdId)) throw nf('Household not found');
  const db = await tenantDb(u); const sc = householdScope(u);
  if (!(await db.query(`SELECT h.id FROM household h WHERE h.id = ? AND ${sc.sql}`, [householdId, ...sc.params])).length) throw nf('Household not found');
  const rows = await db.query<any>('SELECT * FROM person WHERE household_id = ? ORDER BY created_at', [householdId]);
  return rows.map((r) => ({ ...r, age: ageOf(r) }));
}

export async function getPerson(u: AuthUser, id: string) {
  if (!uuidOk(id)) throw nf('Person not found');
  const db = await tenantDb(u); const sc = householdScope(u);
  const p = (await db.query<any>(`SELECT p.* FROM person p JOIN household h ON h.id = p.household_id WHERE p.id = ? AND ${sc.sql}`, [id, ...sc.params]))[0];
  if (!p) throw nf('Person not found');
  return { ...p, age: ageOf(p) };
}

const duplicates = (db: Db, householdId: string, name: string, sex: string, exceptId: string) =>
  db.query('SELECT id, full_name, sex, estimated_age_years, date_of_birth FROM person WHERE household_id = ? AND lower(full_name) = lower(?) AND sex = ? AND id <> ?', [householdId, name, sex, exceptId]);

export async function createPerson(u: AuthUser, householdId: string, b: z.infer<typeof personSchema>) {
  if (!uuidOk(householdId)) throw nf('Household not found');
  validatePerson(b);
  const db = await tenantDb(u); let id = '';
  await db.transaction(async (tx) => {
    await editableHousehold(u, householdId, tx);
    const rows = await tx.query<any>('SELECT relationship_to_head FROM person WHERE household_id = ?', [householdId]);
    if (rows.length >= 100) throw new AppError(409, 'LIMIT', 'Too many members in one household');
    if (b.relationshipToHead === 'HEAD' && rows.some((r) => r.relationshipToHead === 'HEAD')) throw new AppError(409, 'HEAD_EXISTS', 'This household already has a head');
    const cols = KEYS.map((k) => COL[k]);
    id = (await tx.query<{ id: string }>(`INSERT INTO person (household_id, state_id, ${cols.join(',')}, created_by_id) VALUES (?,?,${cols.map(() => '?').join(',')},?) RETURNING id`,
      [householdId, u.stateId, ...KEYS.map((k) => (b as any)[k] ?? null), u.id]))[0].id;
    await auditState(tx, { actorUserId: u.id, stateId: u.stateId!, action: 'PERSON_CREATED', entityType: 'Person', entityId: id });
  });
  return { person: await getPerson(u, id), duplicateSuggestions: await duplicates(db, householdId, b.fullName, b.sex, id) };
}

export async function patchPerson(u: AuthUser, id: string, b: z.infer<typeof patchPersonSchema>) {
  if (!uuidOk(id)) throw nf('Person not found');
  const db = await tenantDb(u);
  await db.transaction(async (tx) => {
    const cur = (await tx.query<any>('SELECT * FROM person WHERE id = ? FOR UPDATE', [id]))[0];
    if (!cur || cur.createdById !== u.id) throw nf('Person not found');
    await editableHousehold(u, cur.householdId, tx);
    if (b.expectedVersion !== undefined && b.expectedVersion !== cur.version) throw new AppError(409, 'VERSION_CONFLICT', 'The record was changed elsewhere. Reload and try again.');
    const merged: P = { ...Object.fromEntries(KEYS.map((c) => [c, cur[c] ?? undefined])), ...b } as P;
    if (b.dateOfBirth !== undefined) merged.estimatedAgeYears = b.estimatedAgeYears;
    validatePerson(merged);
    if (b.relationshipToHead === 'HEAD' && cur.relationshipToHead !== 'HEAD') {
      if ((await tx.query('SELECT id FROM person WHERE household_id = ? AND relationship_to_head = ? AND id <> ?', [cur.householdId, 'HEAD', id])).length) throw new AppError(409, 'HEAD_EXISTS', 'This household already has a head');
    }
    const keys = KEYS.filter((c) => (b as any)[c] !== undefined);
    if (keys.length) await tx.exec(`UPDATE person SET ${[...keys.map((k) => `${COL[k]} = ?`), 'version = version + 1', 'updated_at = now()'].join(', ')} WHERE id = ?`, [...keys.map((k) => (b as any)[k]), id]);
    await auditState(tx, { actorUserId: u.id, stateId: u.stateId!, action: 'PERSON_UPDATED', entityType: 'Person', entityId: id });
  });
  const person = await getPerson(u, id);
  return { person, duplicateSuggestions: await duplicates(db, person.householdId, person.fullName, person.sex, id) };
}
