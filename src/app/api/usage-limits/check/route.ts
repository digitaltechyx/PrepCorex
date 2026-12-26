import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { verifyClientDataIdToken } from "@/lib/client-delegate-server";
import {
  assertClientBuyLabelPurchaseAllowed,
  assertClientDisposeAllowed,
  assertClientMonthlyUsageAllowed,
  assertClientProductReturnAllowed,
  assertClientProductSkuAllowed,
  assertClientQuarantineAllowed,
  assertClientStoreConnectionAllowed,
  UsageLimitError,
} from "@/lib/org-usage-limits-server";
import type { ProductSkuLine } from "@/lib/org-usage-limits";

export const dynamic = "force-dynamic";

const CHECK_KINDS = new Set([
  "inbound",
  "outbound",
  "buy_label",
  "store_connection",
  "dispose",
  "quarantine",
  "product_return",
]);

/**
 * Pre-flight check before client Firestore creates (inbound / outbound / dispose / returns).
 * Body: { kind, userId?, additionalCount?, lines?, amountCents?, returnType? }
 */
export async function POST(request: NextRequest) {
  try {
    const header = request.headers.get("authorization") || "";
    if (!header.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const token = header.slice("Bearer ".length).trim();
    const decoded = await verifyClientDataIdToken(token);
    const uid = decoded?.uid;
    if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const kind = CHECK_KINDS.has(String(body.kind || "")) ? String(body.kind) : null;
    if (!kind) {
      return NextResponse.json(
        {
          error:
            "kind must be inbound, outbound, buy_label, store_connection, dispose, quarantine, or product_return.",
        },
        { status: 400 }
      );
    }

    const targetUserId = String(body.userId || uid).trim() || uid;
    const targetSnap = await adminDb().collection("users").doc(targetUserId).get();
    if (!targetSnap.exists) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }
    const target = targetSnap.data() || {};
    const organizationId =
      String(target.organizationId || "").trim() || MASTER_ORGANIZATION_ID;

    if (targetUserId !== uid) {
      const actorSnap = await adminDb().collection("users").doc(uid).get();
      const actor = actorSnap.exists ? actorSnap.data() || {} : {};
      const actorOrg = String(actor.organizationId || "").trim();
      const role = String(actor.role || "").toLowerCase();
      const isPlatform = role === "admin" || role === "sub_admin";
      const sameOrg = actorOrg && actorOrg === organizationId;
      const orgRole = String(actor.organizationRole || "").trim();
      const isPartner =
        orgRole === "org_owner" || orgRole === "org_admin" || orgRole === "org_staff";
      if (!isPlatform && !(isPartner && sameOrg)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const additionalCount = Math.max(1, Math.floor(Number(body.additionalCount) || 1));

    if (kind === "buy_label") {
      const result = await assertClientBuyLabelPurchaseAllowed({
        clientUserId: targetUserId,
        additionalCount,
        additionalAmountCents: Math.max(0, Math.floor(Number(body.amountCents) || 0)),
      });
      return NextResponse.json({ ok: true, ...result });
    }

    if (kind === "store_connection") {
      const result = await assertClientStoreConnectionAllowed({
        clientUserId: targetUserId,
        additionalCount,
      });
      return NextResponse.json({ ok: true, ...result });
    }

    if (kind === "dispose") {
      const result = await assertClientDisposeAllowed({
        clientUserId: targetUserId,
        additionalCount,
      });
      return NextResponse.json({ ok: true, ...result });
    }

    if (kind === "quarantine") {
      const result = await assertClientQuarantineAllowed({
        clientUserId: targetUserId,
        additionalCount,
      });
      return NextResponse.json({ ok: true, ...result });
    }

    if (kind === "product_return") {
      const lines = Array.isArray(body.lines) ? (body.lines as ProductSkuLine[]) : [];
      const result = await assertClientProductReturnAllowed({
        clientUserId: targetUserId,
        additionalCount,
        returnType: body.returnType,
        lines,
      });
      return NextResponse.json({ ok: true, ...result });
    }

    const result = await assertClientMonthlyUsageAllowed({
      organizationId,
      clientUserId: targetUserId,
      kind: kind === "outbound" ? "outbound" : "inbound",
      additionalCount,
    });

    if (kind === "inbound") {
      const lines = Array.isArray(body.lines) ? (body.lines as ProductSkuLine[]) : [];
      await assertClientProductSkuAllowed({
        organizationId,
        clientUserId: targetUserId,
        lines,
      });
    }

    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    if (e instanceof UsageLimitError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status });
    }
    console.error("[POST /api/usage-limits/check]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Limit check failed." },
      { status: 500 }
    );
  }
}
