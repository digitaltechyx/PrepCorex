import { NextRequest, NextResponse } from "next/server";
import { processWhiteLabelSetupReminders } from "@/lib/white-label-partner-applications-server";

export const dynamic = "force-dynamic";

const CRON_SECRET = process.env.CRON_SECRET || process.env.INVOICE_CRON_SECRET;

function isAuthorized(request: NextRequest): boolean {
  if (!CRON_SECRET) return false;
  const header = request.headers.get("authorization");
  if (header === `Bearer ${CRON_SECRET}`) return true;
  return new URL(request.url).searchParams.get("secret") === CRON_SECRET;
}

async function handle(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await processWhiteLabelSetupReminders();
    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Reminder processing failed" },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return handle(request);
}

export async function POST(request: NextRequest) {
  return handle(request);
}
