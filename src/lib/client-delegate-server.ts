import type { DecodedIdToken } from "firebase-admin/auth";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { isAdminLikeUserDoc } from "@/lib/api-admin-auth";
import { isActiveDelegateDoc } from "@/lib/client-delegate";
import { hasFeature } from "@/lib/permissions";
import type { UserProfile } from "@/types";

const CACHE_TTL_MS = 15_000;
const dataUidCache = new Map<string, { uid: string; expiresAt: number }>();

export type ClientActorContext = {
  actorUid: string;
  dataUid: string;
  isDelegate: boolean;
  actor: Record<string, unknown> | null;
  owner: Record<string, unknown> | null;
};

function asProfile(uid: string, data: Record<string, unknown> | null): UserProfile | null {
  if (!data) return null;
  return { uid, ...data } as UserProfile;
}

export async function loadClientActor(actorUid: string): Promise<ClientActorContext> {
  const uid = String(actorUid || "").trim();
  const actorSnap = uid ? await adminDb().collection("users").doc(uid).get() : null;
  const actor = actorSnap?.exists ? ((actorSnap.data() || {}) as Record<string, unknown>) : null;
  const ownerUid = String(actor?.clientAccountOwnerUid || "").trim();
  const isDelegate = Boolean(ownerUid) && ownerUid !== uid && isActiveDelegateDoc(actor);
  if (!isDelegate) {
    return { actorUid: uid, dataUid: uid, isDelegate: false, actor, owner: actor };
  }
  const ownerSnap = await adminDb().collection("users").doc(ownerUid).get();
  const owner = ownerSnap.exists ? ((ownerSnap.data() || {}) as Record<string, unknown>) : null;
  return {
    actorUid: uid,
    dataUid: ownerUid,
    isDelegate: true,
    actor,
    owner,
  };
}

export async function resolveClientDataUid(actorUid: string): Promise<string> {
  const uid = String(actorUid || "").trim();
  if (!uid) return uid;
  const cached = dataUidCache.get(uid);
  if (cached && cached.expiresAt > Date.now()) return cached.uid;
  const ctx = await loadClientActor(uid);
  dataUidCache.set(uid, { uid: ctx.dataUid, expiresAt: Date.now() + CACHE_TTL_MS });
  return ctx.dataUid;
}

export async function callerCanAccessClientUid(
  callerUid: string,
  targetUid: string
): Promise<boolean> {
  const caller = String(callerUid || "").trim();
  const target = String(targetUid || "").trim();
  if (!caller || !target) return false;
  if (caller === target) return true;
  const dataUid = await resolveClientDataUid(caller);
  return dataUid === target;
}

export async function verifyClientDataIdToken(token: string): Promise<DecodedIdToken> {
  const decoded = await adminAuth().verifyIdToken(token);
  const dataUid = await resolveClientDataUid(decoded.uid);
  if (dataUid === decoded.uid) return decoded;
  return { ...decoded, uid: dataUid };
}

export async function verifyClientDataBearerToken(
  request: Request
): Promise<DecodedIdToken | null> {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  if (!token) return null;
  try {
    return await verifyClientDataIdToken(token);
  } catch {
    return null;
  }
}

export async function assertCanManageClientDelegates(
  actorUid: string,
  ownerUid: string
): Promise<
  | { ok: true; actorUid: string; ownerUid: string; owner: UserProfile; isAdmin: boolean }
  | { ok: false; status: number; error: string }
> {
  const actorId = String(actorUid || "").trim();
  const ownerId = String(ownerUid || "").trim();
  if (!actorId || !ownerId) {
    return { ok: false, status: 400, error: "Client account is required." };
  }

  const actorSnap = await adminDb().collection("users").doc(actorId).get();
  if (!actorSnap.exists) {
    return { ok: false, status: 403, error: "Forbidden" };
  }
  const actor = (actorSnap.data() || {}) as Record<string, unknown>;
  const actorOwner = String(actor.clientAccountOwnerUid || "").trim();
  if (actorOwner) {
    return { ok: false, status: 403, error: "Delegated users cannot manage team access." };
  }

  const isAdmin = isAdminLikeUserDoc(actor);
  if (!isAdmin && actorId !== ownerId) {
    return { ok: false, status: 403, error: "Forbidden" };
  }

  const ownerSnap = await adminDb().collection("users").doc(ownerId).get();
  if (!ownerSnap.exists) {
    return { ok: false, status: 404, error: "Client account not found." };
  }
  const ownerData = (ownerSnap.data() || {}) as Record<string, unknown>;
  if (String(ownerData.clientAccountOwnerUid || "").trim()) {
    return { ok: false, status: 400, error: "Team access can only be managed on a client account." };
  }
  const role = String(ownerData.role || "").toLowerCase();
  const roles = Array.isArray(ownerData.roles)
    ? ownerData.roles.map((r) => String(r).toLowerCase())
    : [];
  if (role !== "user" && !roles.includes("user")) {
    return { ok: false, status: 400, error: "Team access is only available for client accounts." };
  }

  const owner = asProfile(ownerId, ownerData);
  if (!owner) {
    return { ok: false, status: 404, error: "Client account not found." };
  }
  if (!isAdmin && !hasFeature(owner, "team_access")) {
    return { ok: false, status: 403, error: "Team access is not enabled for this client." };
  }
  return { ok: true, actorUid: actorId, ownerUid: ownerId, owner, isAdmin };
}

export async function loadEffectiveClientProfile(actorUid: string): Promise<UserProfile | null> {
  const ctx = await loadClientActor(actorUid);
  if (!ctx.isDelegate) {
    return asProfile(ctx.actorUid, ctx.actor);
  }
  if (!ctx.owner || !ctx.actor) return null;
  const owner = asProfile(ctx.dataUid, ctx.owner);
  if (!owner) return null;
  return {
    ...owner,
    uid: ctx.dataUid,
    actorUid: ctx.actorUid,
    isClientDelegate: true,
    clientAccountOwnerUid: ctx.dataUid,
    email: (ctx.actor.email as string | null | undefined) ?? owner.email ?? null,
    name: (ctx.actor.name as string | null | undefined) ?? owner.name ?? null,
    phone: (ctx.actor.phone as string | null | undefined) ?? owner.phone ?? null,
    features: Array.isArray(ctx.actor.features) ? (ctx.actor.features as UserProfile["features"]) : [],
    role: "user",
    roles: ["user"],
  };
}

export function serializeDelegate(uid: string, data: Record<string, unknown>) {
  return {
    uid,
    name: String(data.name || ""),
    email: String(data.email || ""),
    phone: String(data.phone || ""),
    status: String(data.status || "approved"),
    features: Array.isArray(data.features) ? data.features.map(String) : [],
    createdAt: data.createdAt ?? null,
    createdByUid: data.createdByUid ? String(data.createdByUid) : null,
  };
}
