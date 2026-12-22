import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api-admin-auth";
import { adminDb } from "@/lib/firebase-admin";
import {
  clearAdminOpsSummaries,
  listAdminOpsSummaries,
  readAdminOpsSummaryState,
  writeAdminOpsSummaryState,
} from "@/lib/admin-ops-summary";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  try {
    const db = adminDb();
    const [summaries, state] = await Promise.all([
      listAdminOpsSummaries(db),
      readAdminOpsSummaryState(db, admin.uid),
    ]);
    const latestSlotId = summaries[0]?.slotId || null;
    const unseen = Boolean(latestSlotId && latestSlotId !== state.lastSeenSlotId);
    return NextResponse.json({
      summaries,
      lastSeenSlotId: state.lastSeenSlotId,
      firstOpened: Boolean(state.firstOpenedAtMs),
      unseen,
      latestSlotId,
    });
  } catch (err) {
    console.error("[admin/ops-summaries] GET", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not load work summaries." },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const body = await request.json().catch(() => ({}));
  try {
    const state = await writeAdminOpsSummaryState(adminDb(), admin.uid, {
      lastSeenSlotId:
        body.lastSeenSlotId === undefined
          ? undefined
          : body.lastSeenSlotId == null
            ? null
            : String(body.lastSeenSlotId),
      markOpened: body.markOpened === true,
    });
    return NextResponse.json({ ok: true, ...state });
  } catch (err) {
    console.error("[admin/ops-summaries] PATCH", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not update summary state." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  try {
    const deleted = await clearAdminOpsSummaries(adminDb());
    return NextResponse.json({ ok: true, deleted });
  } catch (err) {
    console.error("[admin/ops-summaries] DELETE", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not clear work summaries." },
      { status: 500 }
    );
  }
}
