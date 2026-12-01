import { NextRequest, NextResponse } from "next/server";
import {
  proofOfDeliveryRef,
  requireProofOfDeliveryAuth,
  serializeProofOfDeliveryFile,
} from "@/lib/proof-of-delivery-server";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/** Admin: remove a POD metadata row (Drive file left in place). */
export async function DELETE(request: NextRequest, context: RouteContext) {
  const access = await requireProofOfDeliveryAuth(request);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }
  if (!access.auth.isAdmin) {
    return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  const { id } = await context.params;
  const ref = proofOfDeliveryRef(String(id || "").trim());
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
  const file = serializeProofOfDeliveryFile(
    snap.id,
    (snap.data() || {}) as Record<string, unknown>
  );
  await ref.delete();
  return NextResponse.json({ success: true, id: file.id });
}
