import type { Prisma } from "@frameloop/db";

/** Append-only "who changed what, when" (SPEC_ADDENDUM_2 §3.1). Never put secrets in diff. */
export function audit(db: Prisma.TransactionClient, userId: string | null, action: string, entity: string, entityId: string | null, diff: Record<string, unknown> = {}) {
  return db.auditLog.create({ data: { userId, action, entity, entityId, diff: diff as Prisma.InputJsonValue } });
}
