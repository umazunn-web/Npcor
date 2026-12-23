import { scopedDb } from '../database';
import { Db } from '../database/types';
import { AppError } from '../lib/errors';
import { AuthUser } from '../lib/roles';

/**
 * The ONLY way request handlers reach census records: the state comes from the authenticated user's
 * server-side assignment. National administrators cannot open state records at all.
 */
export async function tenantDb(user: AuthUser): Promise<Db> {
  if (user.role === 'SUPER_ADMIN') throw new AppError(403, 'TENANT_FORBIDDEN', 'National administrators use aggregate reports, not state records');
  if (!user.stateId) throw new AppError(403, 'TENANT_NOT_ASSIGNED', 'No state assignment for this account');
  return scopedDb(user.stateId);
}

/** SQL restricting household rows (alias h) to what this role may see. */
export function householdScope(u: AuthUser, alias = 'h'): { sql: string; params: unknown[] } {
  switch (u.role) {
    case 'ENUMERATOR': return { sql: `${alias}.created_by_id = ?`, params: [u.id] };
    case 'WARD_SUPERVISOR': return { sql: `${alias}.ward_id = ?`, params: [u.wardId] };
    case 'LGA_OFFICER': return { sql: `${alias}.lga_id = ?`, params: [u.lgaId] };
    case 'STATE_ADMIN': return { sql: `${alias}.state_id = ?`, params: [u.stateId] };
    default: throw new AppError(403, 'FORBIDDEN', 'You do not have permission');
  }
}
