import { Request } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { getDb } from '../database';
import { AppError } from '../lib/errors';
import { nextRegistrationNumber } from '../lib/counter';
import { generateTemporaryPassword, hashPassword } from '../lib/password';
import { AuthUser, CAN_CREATE, ROLES, Role } from '../lib/roles';
import { auditMaster } from './audit';
import { reauthenticate } from './auth.service';
import { Chain, assertCovers, chainOf } from './geography.service';

/** Registration-number prefixes (same ORG/PREFIX/YEAR/000001 format as the Lawyers Association system). */
export const PREFIX: Record<Role, string> = { SUPER_ADMIN: 'NAT', STATE_ADMIN: 'STA', LGA_OFFICER: 'LGO', WARD_SUPERVISOR: 'WSV', ENUMERATOR: 'ENM' };
const MANAGEABLE: Record<Role, Role[]> = { SUPER_ADMIN: [...ROLES], STATE_ADMIN: ['LGA_OFFICER', 'WARD_SUPERVISOR', 'ENUMERATOR'], LGA_OFFICER: ['WARD_SUPERVISOR', 'ENUMERATOR'], WARD_SUPERVISOR: ['ENUMERATOR'], ENUMERATOR: [] };

/* eslint-disable @typescript-eslint/no-explicit-any */
const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optText = (max: number) => z.preprocess(blank, z.string().trim().max(max).optional());
const optEmail = z.preprocess(blank, z.string().trim().toLowerCase().email().max(254).optional());
const optPhone = z.preprocess(blank, z.string().trim().min(5).max(30).optional());
export const photoSchema = z.string().max(120000).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/, 'Photo must be a small JPEG, PNG or WebP image');
const geo = { stateId: z.string().uuid().optional(), lgaId: z.string().uuid().optional(), wardId: z.string().uuid().optional(), enumerationAreaId: z.string().uuid().optional() };
const reauth = { confirmPassword: z.string().min(1).max(200), mfaCode: z.string().regex(/^\d{6}$/).optional() };

// Registration form: full name, role, phone (optional), email (optional), position, photo (optional) + the area.
export const createStaffSchema = z.object({ fullName: z.string().trim().min(3).max(160), role: z.enum(ROLES), phone: optPhone, email: optEmail, position: optText(120), photo: photoSchema.optional(), ...geo, ...reauth });
export const updateStaffSchema = z.object({ fullName: z.string().trim().min(3).max(160).optional(), phone: z.union([optPhone, z.literal(null)]), email: z.union([optEmail, z.literal(null)]), position: z.union([optText(120), z.literal(null)]), photo: z.union([photoSchema, z.literal(null)]).optional(), ...geo, ...reauth });
export const reauthSchema = z.object(reauth);

async function targetChain(role: Role, g: { stateId?: string; lgaId?: string; wardId?: string; enumerationAreaId?: string }): Promise<Chain | null> {
  const need = (v: string | undefined, label: string) => { if (!v) throw new AppError(400, 'VALIDATION_ERROR', `${label} is required for this role`); return v; };
  switch (role) {
    case 'SUPER_ADMIN': return null;
    case 'STATE_ADMIN': return chainOf('state', need(g.stateId, 'State'));
    case 'LGA_OFFICER': return chainOf('lga', need(g.lgaId, 'LGA'));
    case 'WARD_SUPERVISOR': return chainOf('ward', need(g.wardId, 'Ward'));
    case 'ENUMERATOR': return chainOf('ea', need(g.enumerationAreaId, 'Enumeration area'));
  }
}

const SELECT = `SELECT u.id, u.staff_id, u.full_name, u.email, u.phone, u.position, u.status, u.mfa_enabled, u.last_login_at, u.created_at, u.registered_by,
  (u.photo_data IS NOT NULL) AS has_photo, a.role_code AS role, a.id AS assignment_id, a.state_id, a.lga_id, a.ward_id, a.enumeration_area_id,
  s.name AS state_name, l.name AS lga_name, w.name AS ward_name, e.code AS area_code
  FROM app_user u JOIN user_assignment a ON a.user_id = u.id AND a.status = 'ACTIVE'
  LEFT JOIN state s ON s.id = a.state_id LEFT JOIN lga l ON l.id = a.lga_id LEFT JOIN ward w ON w.id = a.ward_id LEFT JOIN enumeration_area e ON e.id = a.enumeration_area_id`;

function scopeSql(a: AuthUser): { sql: string; params: unknown[] } {
  const roles = MANAGEABLE[a.role];
  if (!roles.length) throw new AppError(403, 'FORBIDDEN', 'You do not have permission');
  const base = ' WHERE a.role_code = ANY(?)';
  if (a.role === 'SUPER_ADMIN') return { sql: base, params: [roles] };
  if (a.role === 'STATE_ADMIN') return { sql: `${base} AND a.state_id = ?`, params: [roles, a.stateId] };
  if (a.role === 'LGA_OFFICER') return { sql: `${base} AND a.lga_id = ?`, params: [roles, a.lgaId] };
  return { sql: `${base} AND a.ward_id = ?`, params: [roles, a.wardId] };
}
const uuidOk = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

export async function listStaff(a: AuthUser, q: { search?: string; role?: string; status?: string; offset: number; pageSize: number }) {
  const sc = scopeSql(a); let sql = sc.sql; const params = [...sc.params];
  if (q.search) { sql += ' AND (u.full_name ILIKE ? OR u.email ILIKE ? OR u.staff_id ILIKE ? OR u.phone ILIKE ?)'; const s = `%${q.search.replace(/[%_\\]/g, '')}%`; params.push(s, s, s, s); }
  if (q.role && (ROLES as readonly string[]).includes(q.role)) { sql += ' AND a.role_code = ?'; params.push(q.role); }
  if (q.status && ['ACTIVE', 'DISABLED', 'LOCKED'].includes(q.status)) { sql += ' AND u.status = ?'; params.push(q.status); }
  const db = getDb();
  const total = Number((await db.query<{ c: number }>(`SELECT COUNT(*) AS c FROM app_user u JOIN user_assignment a ON a.user_id = u.id AND a.status = 'ACTIVE'${sql}`, params))[0].c);
  const items = await db.query(`${SELECT}${sql} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`, [...params, q.pageSize, q.offset]);
  return { items, total };
}

export async function getStaff(a: AuthUser, id: string) {
  if (!uuidOk(id)) throw new AppError(404, 'NOT_FOUND', 'Staff member not found');
  const sc = scopeSql(a);
  const r = (await getDb().query(`${SELECT.replace('(u.photo_data IS NOT NULL) AS has_photo,', '(u.photo_data IS NOT NULL) AS has_photo, u.photo_data,')}${sc.sql} AND u.id = ?`, [...sc.params, id]))[0];
  if (!r) throw new AppError(404, 'NOT_FOUND', 'Staff member not found');
  return r;
}

const conflict = (e: unknown) => (e as { code?: string }).code === '23505';
async function assertNoConflict(role: Role, c: Chain | null, exceptUserId?: string) {
  const col = role === 'LGA_OFFICER' ? ['a.lga_id', c?.lgaId] : role === 'WARD_SUPERVISOR' ? ['a.ward_id', c?.wardId] : role === 'ENUMERATOR' ? ['a.enumeration_area_id', c?.eaId] : null;
  if (!col) return;
  const rows = await getDb().query(`SELECT a.user_id FROM user_assignment a WHERE a.status = 'ACTIVE' AND a.role_code = ? AND ${col[0]} = ?${exceptUserId ? ' AND a.user_id <> ?' : ''} LIMIT 1`, [role, col[1], ...(exceptUserId ? [exceptUserId] : [])]);
  if (rows.length) throw new AppError(409, 'ASSIGNMENT_CONFLICT', 'This area already has an active responsible person for that role');
}

export async function createStaff(a: AuthUser, b: z.infer<typeof createStaffSchema>, req: Request) {
  if (!CAN_CREATE[a.role].includes(b.role)) throw new AppError(403, 'FORBIDDEN_ROLE', 'You cannot create accounts with this role');
  await reauthenticate(a, b.confirmPassword, b.mfaCode);
  const c = await targetChain(b.role, b);
  if (c) assertCovers(a, c);
  await assertNoConflict(b.role, c);
  const temp = generateTemporaryPassword(); const hash = await hashPassword(temp);
  let id = ''; let registrationNumber = '';
  try {
    await getDb().transaction(async (tx) => {
      registrationNumber = await nextRegistrationNumber(tx, env.ORG_CODE, PREFIX[b.role]);
      id = (await tx.query<{ id: string }>(`INSERT INTO app_user (staff_id, full_name, email, phone, position, photo_data, password_hash, status, must_change_password, registered_by, created_by_id)
        VALUES (?,?,?,?,?,?,?,'ACTIVE', true, ?, ?) RETURNING id`, [registrationNumber, b.fullName, b.email ?? null, b.phone ?? null, b.position ?? null, b.photo ?? null, hash, a.fullName, a.id]))[0].id;
      await tx.exec('INSERT INTO user_assignment (user_id, role_code, state_id, lga_id, ward_id, enumeration_area_id, assigned_by_id) VALUES (?,?,?,?,?,?,?)',
        [id, b.role, c?.stateId ?? null, c?.lgaId ?? null, c?.wardId ?? null, c?.eaId ?? null, a.id]);
    });
  } catch (e) {
    if (conflict(e)) { const d = String((e as { detail?: string }).detail ?? ''); throw new AppError(409, /email/.test(d) ? 'EMAIL_EXISTS' : /phone/.test(d) ? 'PHONE_EXISTS' : 'ASSIGNMENT_CONFLICT', 'Duplicate value'); }
    throw e;
  }
  await auditMaster(req, { actorUserId: a.id, action: 'STAFF_REGISTERED', entityType: 'User', entityId: id, stateId: c?.stateId, metadata: { role: b.role, registrationNumber } });
  return { user: await getStaff(a, id), registrationNumber, loginId: b.email ?? b.phone ?? registrationNumber, temporaryPassword: temp };
}

/** Move a user to a new area (same role). Ends the old assignment; history is kept. */
export async function reassign(a: AuthUser, userId: string, g: { stateId?: string; lgaId?: string; wardId?: string; enumerationAreaId?: string }, req: Request) {
  const cur = await getStaff(a, userId);
  const role = cur.role as Role;
  const c = await targetChain(role, g);
  if (c) assertCovers(a, c);
  await assertNoConflict(role, c, userId);
  try {
    await getDb().transaction(async (tx) => {
      await tx.exec("UPDATE user_assignment SET status = 'ENDED', ends_at = now() WHERE user_id = ? AND status = 'ACTIVE'", [userId]);
      await tx.exec('INSERT INTO user_assignment (user_id, role_code, state_id, lga_id, ward_id, enumeration_area_id, assigned_by_id) VALUES (?,?,?,?,?,?,?)', [userId, role, c?.stateId ?? null, c?.lgaId ?? null, c?.wardId ?? null, c?.eaId ?? null, a.id]);
      await tx.exec('UPDATE app_user SET token_version = token_version + 1 WHERE id = ?', [userId]);
    });
  } catch (e) { if (conflict(e)) throw new AppError(409, 'ASSIGNMENT_CONFLICT', 'This area already has an active responsible person for that role'); throw e; }
  await auditMaster(req, { actorUserId: a.id, action: 'ASSIGNMENT_CHANGED', entityType: 'User', entityId: userId, stateId: c?.stateId });
}

export async function updateStaff(a: AuthUser, id: string, b: z.infer<typeof updateStaffSchema>, req: Request) {
  await getStaff(a, id);
  await reauthenticate(a, b.confirmPassword, b.mfaCode);
  const sets: string[] = []; const params: unknown[] = [];
  const set = (col: string, v: unknown) => { if (v !== undefined) { sets.push(`${col} = ?`); params.push(v); } };
  set('full_name', b.fullName); set('phone', b.phone); set('email', b.email); set('position', b.position); set('photo_data', b.photo);
  if (sets.length) {
    try { await getDb().exec(`UPDATE app_user SET ${sets.join(', ')}, updated_at = now() WHERE id = ?`, [...params, id]); }
    catch (e) { if (conflict(e)) throw new AppError(409, /email/.test(String((e as { detail?: string }).detail)) ? 'EMAIL_EXISTS' : 'PHONE_EXISTS', 'Duplicate value'); throw e; }
  }
  if (b.stateId || b.lgaId || b.wardId || b.enumerationAreaId) await reassign(a, id, b, req);
  await auditMaster(req, { actorUserId: a.id, action: 'STAFF_UPDATED', entityType: 'User', entityId: id });
  return getStaff(a, id);
}

export async function setStatus(a: AuthUser, id: string, status: 'ACTIVE' | 'DISABLED', b: z.infer<typeof reauthSchema>, req: Request) {
  if (id === a.id) throw new AppError(400, 'INVALID_OPERATION', 'You cannot change your own account status');
  await getStaff(a, id);
  await reauthenticate(a, b.confirmPassword, b.mfaCode);
  await getDb().exec('UPDATE app_user SET status = ?, token_version = token_version + 1, updated_at = now() WHERE id = ?', [status, id]);
  await auditMaster(req, { actorUserId: a.id, action: status === 'DISABLED' ? 'STAFF_SUSPENDED' : 'STAFF_REACTIVATED', entityType: 'User', entityId: id });
  return getStaff(a, id);
}

export async function resetPassword(a: AuthUser, id: string, b: z.infer<typeof reauthSchema>, req: Request) {
  if (id === a.id) throw new AppError(400, 'INVALID_OPERATION', 'Use Change password for your own account');
  await getStaff(a, id);
  await reauthenticate(a, b.confirmPassword, b.mfaCode);
  const temp = generateTemporaryPassword();
  await getDb().exec('UPDATE app_user SET password_hash = ?, must_change_password = true, failed_logins = 0, locked_until = NULL, token_version = token_version + 1, password_changed_at = now(), updated_at = now() WHERE id = ?', [await hashPassword(temp), id]);
  await auditMaster(req, { actorUserId: a.id, action: 'STAFF_PASSWORD_RESET', entityType: 'User', entityId: id });
  return { temporaryPassword: temp };
}

export async function assignmentHistory(a: AuthUser, id: string) {
  await getStaff(a, id);
  return getDb().query(`SELECT a.id, a.role_code AS role, a.status, a.starts_at, a.ends_at, s.name AS state_name, l.name AS lga_name, w.name AS ward_name, e.code AS area_code, ab.full_name AS assigned_by
    FROM user_assignment a LEFT JOIN state s ON s.id = a.state_id LEFT JOIN lga l ON l.id = a.lga_id LEFT JOIN ward w ON w.id = a.ward_id
    LEFT JOIN enumeration_area e ON e.id = a.enumeration_area_id LEFT JOIN app_user ab ON ab.id = a.assigned_by_id WHERE a.user_id = ? ORDER BY a.starts_at DESC, a.created_at DESC`, [id]);
}
