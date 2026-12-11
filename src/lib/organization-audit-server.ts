import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import { ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";
import type { OrganizationAuditEvent, OrganizationAuditEventType } from "@/types";

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function toIso(value: unknown): string {
  if (value == null) return new Date().toISOString();
  if (typeof value === "string") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && value !== null) {
    if ("toDate" in value && typeof (value as { toDate: () => Date }).toDate === "function") {
      return (value as { toDate: () => Date }).toDate().toISOString();
    }
    if ("seconds" in value && typeof (value as { seconds: number }).seconds === "number") {
      return new Date((value as { seconds: number }).seconds * 1000).toISOString();
    }
  }
  return new Date().toISOString();
}

export async function appendOrganizationAuditEvent(input: {
  organizationId: string;
  type: OrganizationAuditEventType;
  action?: string | null;
  description?: string | null;
  actorUserId?: string | null;
  targetUserId?: string | null;
  metadata?: Record<string, unknown> | null;
}): Promise<string> {
  const organizationId = asString(input.organizationId);
  if (!organizationId) throw new Error("organizationId is required.");

  const ref = await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(organizationId)
    .collection("auditLog")
    .add({
      type: input.type,
      action: input.action || null,
      description: input.description || null,
      actorUserId: input.actorUserId || null,
      targetUserId: input.targetUserId || null,
      metadata: input.metadata || null,
      occurredAt: adminFieldValue().serverTimestamp(),
      createdAt: adminFieldValue().serverTimestamp(),
    });
  return ref.id;
}

export async function listOrganizationAuditEvents(
  organizationId: string,
  limit = 50
): Promise<OrganizationAuditEvent[]> {
  const id = asString(organizationId);
  if (!id) return [];
  const capped = Math.min(Math.max(1, limit), 100);
  const snap = await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(id)
    .collection("auditLog")
    .orderBy("occurredAt", "desc")
    .limit(capped)
    .get();

  return snap.docs.map((doc) => {
    const data = doc.data() || {};
    return {
      id: doc.id,
      organizationId: id,
      type: data.type as OrganizationAuditEventType,
      action: data.action ?? null,
      description: data.description ?? null,
      actorUserId: data.actorUserId ?? null,
      targetUserId: data.targetUserId ?? null,
      metadata: (data.metadata as Record<string, unknown> | undefined) ?? null,
      occurredAt: toIso(data.occurredAt || data.createdAt),
    };
  });
}
