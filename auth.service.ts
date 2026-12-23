import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { Request } from 'express';
import { env } from '../config/env';
import { dbConfigured, getDb } from '../database';
import { AppError } from '../lib/errors';
import { nextRegistrationNumber } from '../lib/counter';
import { assertStrongPassword, hashPassword, verifyPassword } from '../lib/password';
import { AuthUser, Role } from '../lib/roles';
import { decryptSecret, encryptSecret } from '../lib/secretBox';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../lib/totp';
import { auditMaster } from './audit';

export const BOOT_ID = 'bootstrap-super-admin';
const DUMMY_HASH = bcrypt.hashSync('npcms-dummy-password', 4);
const invalid = () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
const dataKey = () => { if (!env.dataKeyHex) throw new AppError(409, 'MFA_UNAVAILABLE', 'Set JWT_SECRET on the server to use MFA'); return env.dataKeyHex; };

function bootstrapUser(): AuthUser {
  return { id: BOOT_ID, staffId: 'NPCMS-BOOT-0001', fullName: env.bootstrap.fullName, email: env.bootstrap.email, role: 'SUPER_ADMIN', status: 'ACTIVE',
    stateId: null, stateCode: null, stateSlug: null, lgaId: null, wardId: null, enumerationAreaId: null, mustChangePassword: false, mfaEnabled: false, tokenVersion: 0 };
}

const AUTH_SELECT = `SELECT u.id, u.staff_id, u.email, u.full_name, u.status, u.must_change_password, u.mfa_enabled, u.token_version, a.role_code AS role,
  a.state_id, a.lga_id, a.ward_id, a.enumeration_area_id, s.code AS state_code, s.slug AS state_slug
  FROM app_user u JOIN user_assignment a ON a.user_id = u.id AND a.status = 'ACTIVE' LEFT JOIN state s ON s.id = a.state_id`;

/* eslint-disable @typescript-eslint/no-explicit-any */
const toUser = (r: any): AuthUser => ({ id: r.id, staffId: r.staffId, email: r.email ?? '', fullName: r.fullName, role: r.role as Role, status: r.status,
  stateId: r.stateId ?? null, stateCode: r.stateCode ? String(r.stateCode).trim() : null, stateSlug: r.stateSlug ?? null, lgaId: r.lgaId ?? null, wardId: r.wardId ?? null,
  enumerationAreaId: r.enumerationAreaId ?? null, mustChangePassword: !!r.mustChangePassword, mfaEnabled: !!r.mfaEnabled, tokenVersion: Number(r.tokenVersion) });

export async function loadAuthUser(id: string): Promise<AuthUser | null> {
  if (!dbConfigured()) return id === BOOT_ID ? bootstrapUser() : null;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = await getDb().query(`${AUTH_SELECT} WHERE u.id = ? LIMIT 1`, [id]);
  return rows[0] ? toUser(rows[0]) : null;
}

/** First National administrator. Created on first sign-in attempt; must change the password immediately. */
async function ensureBootstrapRow() {
  const db = getDb();
  if ((await db.query('SELECT id FROM app_user WHERE lower(email) = ?', [env.bootstrap.email])).length) return;
  await db.transaction(async (tx) => {
    const staffId = await nextRegistrationNumber(tx, env.ORG_CODE, 'NAT');
    const id = randomUUID();
    const r = await tx.exec(`INSERT INTO app_user (id, staff_id, email, full_name, password_hash, status, must_change_password, registered_by) VALUES (?,?,?,?,?,'ACTIVE', true, 'System') ON CONFLICT DO NOTHING`,
      [id, staffId, env.bootstrap.email, env.bootstrap.fullName, env.bootstrap.passwordHash]);
    if (r.affectedRows === 1) await tx.exec("INSERT INTO user_assignment (user_id, role_code) VALUES (?, 'SUPER_ADMIN')", [id]);
  });
}

async function failure(userId: string) {
  await getDb().exec(`UPDATE app_user SET locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END,
    failed_logins = CASE WHEN failed_logins + 1 >= 5 THEN 0 ELSE failed_logins + 1 END WHERE id = ?`, [userId]);
}

export async function login(identifier: string, password: string, mfaCode: string | undefined, req: Request): Promise<AuthUser> {
  const ident = identifier.trim();
  const isBootstrapId = ident.toLowerCase() === env.bootstrap.email;
  if (!dbConfigured()) { // database not connected yet: built-in first admin only
    const ok = await bcrypt.compare(password, isBootstrapId ? env.bootstrap.passwordHash : DUMMY_HASH);
    if (!isBootstrapId || !ok) throw invalid();
    return bootstrapUser();
  }
  const db = getDb();
  const find = async () => (await db.query(`SELECT u.*, (u.locked_until IS NOT NULL AND u.locked_until > now()) AS locked FROM app_user u
    WHERE lower(u.email) = lower(?) OR u.staff_id = ? OR u.phone = ? ORDER BY u.created_at LIMIT 1`, [ident, ident, ident]))[0];
  let u = await find();
  if (!u && isBootstrapId) { await ensureBootstrapRow(); u = await find(); }
  const ok = await verifyPassword(password, u?.passwordHash ?? DUMMY_HASH);
  if (!u) throw invalid();
  if (u.locked) { await auditMaster(req, { actorUserId: u.id, action: 'LOGIN_BLOCKED_LOCKED', entityType: 'User', entityId: u.id }); throw new AppError(423, 'ACCOUNT_LOCKED', 'Account temporarily locked. Try again later.'); }
  if (!ok) { await failure(u.id); await auditMaster(req, { actorUserId: u.id, action: 'LOGIN_FAILED', entityType: 'User', entityId: u.id }); throw invalid(); }
  if (u.status !== 'ACTIVE') throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is suspended');
  if (u.mfaEnabled) {
    if (!mfaCode) throw new AppError(401, 'MFA_REQUIRED', 'Authentication code required');
    if (!verifyTotp(decryptSecret(u.mfaSecretEnc, dataKey()), mfaCode)) { await failure(u.id); throw new AppError(401, 'INVALID_MFA', 'Invalid authentication code'); }
  }
  await db.exec('UPDATE app_user SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = ?', [u.id]);
  const user = await loadAuthUser(u.id);
  if (!user) throw new AppError(403, 'NO_ASSIGNMENT', 'No active role assignment for this account');
  await auditMaster(req, { actorUserId: u.id, action: 'LOGIN', entityType: 'User', entityId: u.id, stateId: user.stateId });
  return user;
}

const needDb = () => { if (!dbConfigured()) throw new AppError(409, 'DB_NOT_CONFIGURED', 'Connect the database first. Until then the built-in first admin is fixed in code.'); };

export async function changePassword(user: AuthUser, current: string, next: string, req: Request): Promise<AuthUser> {
  needDb();
  const row = (await getDb().query('SELECT password_hash FROM app_user WHERE id = ?', [user.id]))[0];
  if (!row || !(await verifyPassword(current, row.passwordHash))) throw new AppError(400, 'WRONG_PASSWORD', 'Current password is incorrect');
  if (current === next) throw new AppError(400, 'WEAK_PASSWORD', 'Choose a different password');
  assertStrongPassword(next, user.email);
  await getDb().exec('UPDATE app_user SET password_hash = ?, must_change_password = false, password_changed_at = now(), token_version = token_version + 1, updated_at = now() WHERE id = ?', [await hashPassword(next), user.id]);
  await auditMaster(req, { actorUserId: user.id, action: 'PASSWORD_CHANGED', entityType: 'User', entityId: user.id, stateId: user.stateId });
  return (await loadAuthUser(user.id))!;
}

export async function mfaSetup(user: AuthUser) {
  needDb();
  if (user.mfaEnabled) throw new AppError(409, 'MFA_ALREADY_ENABLED', 'MFA is already enabled');
  const secret = generateTotpSecret();
  await getDb().exec('UPDATE app_user SET mfa_secret_enc = ? WHERE id = ?', [encryptSecret(secret, dataKey()), user.id]);
  return { secret, otpauthUri: otpauthUri(secret, user.email || user.staffId) };
}
async function secretOf(userId: string) {
  const r = (await getDb().query('SELECT mfa_secret_enc FROM app_user WHERE id = ?', [userId]))[0];
  if (!r?.mfaSecretEnc) throw new AppError(400, 'MFA_NOT_STARTED', 'Start MFA setup first');
  return decryptSecret(r.mfaSecretEnc, dataKey());
}
export async function mfaEnable(user: AuthUser, code: string, req: Request) {
  needDb();
  if (!verifyTotp(await secretOf(user.id), code)) throw new AppError(400, 'INVALID_MFA', 'Invalid authentication code');
  await getDb().exec('UPDATE app_user SET mfa_enabled = true WHERE id = ?', [user.id]);
  await auditMaster(req, { actorUserId: user.id, action: 'MFA_ENABLED', entityType: 'User', entityId: user.id });
}
export async function mfaDisable(user: AuthUser, password: string, code: string, req: Request) {
  needDb();
  const row = (await getDb().query('SELECT password_hash FROM app_user WHERE id = ?', [user.id]))[0];
  if (!(await verifyPassword(password, row.passwordHash)) || !verifyTotp(await secretOf(user.id), code)) throw new AppError(400, 'INVALID_CREDENTIALS', 'Password or code is incorrect');
  await getDb().exec('UPDATE app_user SET mfa_enabled = false, mfa_secret_enc = NULL WHERE id = ?', [user.id]);
  await auditMaster(req, { actorUserId: user.id, action: 'MFA_DISABLED', entityType: 'User', entityId: user.id });
}

/** Re-authentication for sensitive staff changes: password (+ MFA code if the actor uses MFA). */
export async function reauthenticate(actor: AuthUser, password: string, mfaCode?: string) {
  needDb();
  const row = (await getDb().query('SELECT password_hash, mfa_enabled, mfa_secret_enc FROM app_user WHERE id = ?', [actor.id]))[0];
  if (!row || !(await verifyPassword(password, row.passwordHash))) throw new AppError(403, 'REAUTH_FAILED', 'Password confirmation failed');
  if (row.mfaEnabled && !(mfaCode && verifyTotp(decryptSecret(row.mfaSecretEnc, dataKey()), mfaCode))) throw new AppError(403, 'REAUTH_FAILED', 'Authentication code required');
}
