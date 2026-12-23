export const ROLES = ['SUPER_ADMIN', 'STATE_ADMIN', 'LGA_OFFICER', 'WARD_SUPERVISOR', 'ENUMERATOR'] as const;
export type Role = (typeof ROLES)[number];

export const DASHBOARD_ROUTE: Record<Role, string> = {
  SUPER_ADMIN: '/dashboard/national', STATE_ADMIN: '/dashboard/state', LGA_OFFICER: '/dashboard/lga',
  WARD_SUPERVISOR: '/dashboard/ward', ENUMERATOR: '/dashboard/enumerator',
};

export interface AuthUser {
  id: string; staffId: string; fullName: string; email: string; role: Role; status: string;
  stateId: string | null; stateCode: string | null; stateSlug: string | null;
  lgaId: string | null; wardId: string | null; enumerationAreaId: string | null;
  mustChangePassword: boolean; mfaEnabled: boolean; tokenVersion: number;
}

/** Who may create whom (direct subordinates only). */
export const CAN_CREATE: Record<Role, Role[]> = {
  SUPER_ADMIN: ['SUPER_ADMIN', 'STATE_ADMIN'], STATE_ADMIN: ['LGA_OFFICER'], LGA_OFFICER: ['WARD_SUPERVISOR'],
  WARD_SUPERVISOR: ['ENUMERATOR'], ENUMERATOR: [],
};
