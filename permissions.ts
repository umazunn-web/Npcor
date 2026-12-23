import { RequestHandler } from 'express';
import { AppError } from './errors';
import { Role } from './roles';

const ALL: Role[] = ['SUPER_ADMIN', 'STATE_ADMIN', 'LGA_OFFICER', 'WARD_SUPERVISOR', 'ENUMERATOR'];
const FIELD_LEADS: Role[] = ['STATE_ADMIN', 'LGA_OFFICER', 'WARD_SUPERVISOR'];

export const PERMISSIONS = {
  'geography.read': ALL,
  'geography.manage': ['SUPER_ADMIN', 'STATE_ADMIN'] as Role[],
  'staff.read': ['SUPER_ADMIN', ...FIELD_LEADS] as Role[],
  'staff.manage': ['SUPER_ADMIN', ...FIELD_LEADS] as Role[],
  'household.write': ['ENUMERATOR'] as Role[],
  'household.read': ['STATE_ADMIN', 'LGA_OFFICER', 'WARD_SUPERVISOR', 'ENUMERATOR'] as Role[],
  'review.read': FIELD_LEADS,
  'review.decide': FIELD_LEADS,
  'report.read': ALL,
  'report.refresh': ['SUPER_ADMIN'] as Role[],
  'admin.tenants': ['SUPER_ADMIN'] as Role[],
  'dashboard.state': ['STATE_ADMIN'] as Role[],
  'dashboard.lga': ['LGA_OFFICER'] as Role[],
  'dashboard.ward': ['WARD_SUPERVISOR'] as Role[],
  'dashboard.enumerator': ['ENUMERATOR'] as Role[],
  'dashboard.national': ['SUPER_ADMIN'] as Role[],
} satisfies Record<string, Role[]>;
export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, p: Permission) => PERMISSIONS[p].includes(role);
export const requirePermission = (p: Permission): RequestHandler => (req, _res, next) =>
  req.user && can(req.user.role, p) ? next() : next(new AppError(403, 'FORBIDDEN', 'You do not have permission'));
