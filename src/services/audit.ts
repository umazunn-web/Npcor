import { Request } from 'express';
import { dbConfigured, getDb } from '../database';
import { Db } from '../database/types';

export interface AuditEntry { actorUserId?: string | null; action: string; entityType: string; entityId?: string | null; stateId?: string | null; metadata?: unknown }

/** One audit table for national, state and LGA actions. Never blocks the request if it fails. */
export async function auditMaster(req: Request | null, e: AuditEntry, db?: Db) {
  if (!dbConfigured()) return;
  try {
    await (db ?? getDb()).exec('INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, state_id, ip_address, metadata) VALUES (?,?,?,?,?,?,?::jsonb)',
      [e.actorUserId ?? null, e.action, e.entityType, e.entityId ?? null, e.stateId ?? null, req?.ip?.slice(0, 64) ?? null, e.metadata ? JSON.stringify(e.metadata) : null]);
  } catch (err) { console.error('audit failed', (err as Error).message); }
}

/** Inside a state transaction: failure here rolls the whole action back, so every change is audited. */
export async function auditState(db: Db, e: AuditEntry & { actorUserId: string; stateId: string }) {
  await db.exec('INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, state_id, metadata) VALUES (?,?,?,?,?,?::jsonb)',
    [e.actorUserId, e.action, e.entityType, e.entityId ?? null, e.stateId, e.metadata ? JSON.stringify(e.metadata) : null]);
}
