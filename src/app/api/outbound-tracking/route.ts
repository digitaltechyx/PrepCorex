import { NextRequest, NextResponse } from "next/server";
import {
  assertPublicTrackerAccess,
  publicTrackerAccessDeniedResponse,
} from "@/lib/public-tracker-access";
import { resolveTrackerActor } from "@/lib/tracker-api-auth";
import {
  addOutboundTrackerEntry,
  deleteOutboundTrackerEntry,
  listOutboundTrackerEntries,
  refreshOutboundTrackerEntry,
} from "@/lib/outbound-tracking-service";
import { assertPartnerTrackerAddAllowed, UsageLimitError } from "@/lib/org-usage-limits-server";
import { assertPartnerTrackerFeature, resolveTrackerScope } from "@/lib/tracker-org-scope";

export const dynamic = "force-dynamic";

async function partnerGate(request: NextRequest) {
  const scope = await resolveTrackerScope(request);
  const gate = await assertPartnerTrackerFeature(scope, "manage_outbound_tracker");
  return { scope, gate };
}

export async function GET(request: NextRequest) {
  const access = await assertPublicTrackerAccess(request);
  if (!access.ok) return publicTrackerAccessDeniedResponse(access);
  const { scope, gate } = await partnerGate(request);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  try {
    const entries = await listOutboundTrackerEntries(500, scope.organizationId);
    return NextResponse.json({ entries });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load outbound tracker." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const access = await assertPublicTrackerAccess(request);
  if (!access.ok) return publicTrackerAccessDeniedResponse(access);
  const { scope, gate } = await partnerGate(request);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const actor = await resolveTrackerActor(request);

  let body: { trackingNumber?: string; carrier?: string | null; addedVia?: "scan" | "manual" };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const trackingNumber = String(body.trackingNumber || "").trim();
  if (!trackingNumber) {
    return NextResponse.json({ error: "Tracking number is required." }, { status: 400 });
  }

  try {
    if (scope.organizationId) {
      await assertPartnerTrackerAddAllowed({
        organizationId: scope.organizationId,
        kind: "outbound",
      });
    }
    const entry = await addOutboundTrackerEntry({
      trackingNumber,
      carrier: body.carrier ?? null,
      addedBy: actor.uid || "public",
      addedByName: actor.name,
      addedVia: body.addedVia === "scan" ? "scan" : "manual",
      organizationId: scope.organizationId,
    });
    return NextResponse.json({ entry });
  } catch (e) {
    if (e instanceof UsageLimitError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    const message = e instanceof Error ? e.message : "Failed to add tracking.";
    const status = message.includes("already") ? 409 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function PATCH(request: NextRequest) {
  const access = await assertPublicTrackerAccess(request);
  if (!access.ok) return publicTrackerAccessDeniedResponse(access);
  const { scope, gate } = await partnerGate(request);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  let body: { id?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const id = String(body.id || "").trim();
  if (!id) {
    return NextResponse.json({ error: "id is required." }, { status: 400 });
  }

  try {
    const entry = await refreshOutboundTrackerEntry(id, scope.organizationId);
    if (!entry) {
      return NextResponse.json({ error: "Tracking not found." }, { status: 404 });
    }
    return NextResponse.json({ entry });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to refresh tracking." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const access = await assertPublicTrackerAccess(request);
  if (!access.ok) return publicTrackerAccessDeniedResponse(access);
  const { scope, gate } = await partnerGate(request);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const id = String(request.nextUrl.searchParams.get("id") || "").trim();
  if (!id) {
    return NextResponse.json({ error: "id is required." }, { status: 400 });
  }

  try {
    const deleted = await deleteOutboundTrackerEntry(id, scope.organizationId);
    if (!deleted) {
      return NextResponse.json({ error: "Tracking not found." }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to delete tracking." },
      { status: 500 }
    );
  }
}
