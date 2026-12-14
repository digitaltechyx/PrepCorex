import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, requireAdminOrPartnerOperator } from "@/lib/api-admin-auth";
import {
  loadPrepSavingsBenchmarks,
  savePrepSavingsBenchmarks,
} from "@/lib/prep-savings-benchmarks-server";

export const dynamic = "force-dynamic";

/**
 * GET — platform admin or white-label partner operator (read-only reference rates
 * shown next to org pricing). Partners never write these global benchmarks.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const benchmarks = await loadPrepSavingsBenchmarks();
  return NextResponse.json({ benchmarks });
}

/** PUT — platform admin only (global PrepCorex benchmarks). */
export async function PUT(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const body = await request.json().catch(() => ({}));
  const benchmarks = await savePrepSavingsBenchmarks({
    fbaPerUnit: body.fbaPerUnit,
    fbmPerUnit: body.fbmPerUnit,
    crossdockPerUnit: body.crossdockPerUnit,
    returnsPerUnit: body.returnsPerUnit,
  });
  return NextResponse.json({ ok: true, benchmarks });
}
