import { NextRequest, NextResponse } from "next/server";

import { adminDb } from "@/lib/firebase-admin";
import { getEtsyRedirectUri } from "@/lib/etsy-oauth";
import { getTikTokRedirectUri } from "@/lib/tiktok-oauth";
import { getAmazonRedirectUri } from "@/lib/amazon-sp-api";
import {
  getIntegrationsBaseUrl,
  integrationsAbsoluteUrl,
} from "@/lib/integrations-public-url";
import { ensureShipStationWebhooks } from "@/lib/shipstation-webhooks";
import { verifyClientDataBearerToken } from "@/lib/client-delegate-server";
import { canCallerAccessMarketplaceUser } from "@/lib/marketplace-user-access";

export const dynamic = "force-dynamic";

/**
 * Phase 8 — reconnect / heal tooling (admin or connection owner).
 *
 * - platform=shipstation + connectionId → re-register webhooks on integrations host
 * - platform=meta (or omit) → return Option A redirect/webhook URLs for portal setup
 *
 * No scheduled collectionGroup walks — one-shot only.
 */
export async function POST(request: NextRequest) {
  try {
    const decoded = await verifyClientDataBearerToken(request);
    if (!decoded?.uid) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const platform = String(body.platform || "meta").trim().toLowerCase();
    const connectionId = String(body.connectionId || "").trim();
    const userIdParam = String(body.userId || "").trim();

    const callerSnap = await adminDb().collection("users").doc(decoded.uid).get();
    const caller = callerSnap.data() || {};
    const role = String(caller.role || "").toLowerCase();
    const roles = Array.isArray(caller.roles)
      ? caller.roles.map((r: unknown) => String(r).toLowerCase())
      : [];
    const isAdmin =
      role === "admin" ||
      roles.includes("admin") ||
      role === "sub_admin" ||
      roles.includes("sub_admin");

    const targetUserId = userIdParam || decoded.uid;
    if (!(await canCallerAccessMarketplaceUser(decoded.uid, targetUserId))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (platform === "meta" || platform === "urls") {
      const base = getIntegrationsBaseUrl();
      return NextResponse.json({
        success: true,
        integrationsBaseUrl: base || null,
        redirects: {
          shopify: base ? `${base}/dashboard/integrations/shopify/callback` : null,
          etsy: (() => {
            try {
              return getEtsyRedirectUri();
            } catch {
              return null;
            }
          })(),
          tiktok: (() => {
            try {
              return getTikTokRedirectUri();
            } catch {
              return null;
            }
          })(),
          amazon: (() => {
            try {
              return getAmazonRedirectUri();
            } catch {
              return null;
            }
          })(),
          shipstationWebhook: base
            ? `${base}/api/integrations/shipstation/webhook?token=TOKEN`
            : null,
        },
        note:
          "Register these URLs once in each developer portal. Partner product UI stays on their domain; OAuth/webhooks use this shared host (Option A).",
      });
    }

    if (platform === "shipstation") {
      if (!connectionId) {
        return NextResponse.json({ error: "connectionId is required." }, { status: 400 });
      }
      const connRef = adminDb()
        .collection("users")
        .doc(targetUserId)
        .collection("shipstationConnections")
        .doc(connectionId);
      const snap = await connRef.get();
      if (!snap.exists) {
        return NextResponse.json({ error: "ShipStation connection not found." }, { status: 404 });
      }
      const data = snap.data() || {};
      const apiKey = String(data.apiKey || "").trim();
      const apiSecret = String(data.apiSecret || "").trim();
      if (!apiKey || !apiSecret) {
        return NextResponse.json(
          { error: "ShipStation credentials missing on connection." },
          { status: 400 }
        );
      }
      const result = await ensureShipStationWebhooks({
        userId: targetUserId,
        connectionId,
        creds: { apiKey, apiSecret },
        accountLabel: String(data.accountLabel || "ShipStation"),
      });
      return NextResponse.json({
        success: result.ok,
        webhookIds: result.webhookIds,
        skippedReason: result.skippedReason || null,
        integrationsBaseUrl: getIntegrationsBaseUrl() || null,
        exampleWebhookUrl: (() => {
          try {
            return integrationsAbsoluteUrl("/api/integrations/shipstation/webhook");
          } catch {
            return null;
          }
        })(),
      });
    }

    return NextResponse.json(
      {
        error:
          "Unsupported platform. Use platform=shipstation to heal webhooks, or platform=meta for redirect URL list.",
      },
      { status: 400 }
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Reconnect failed" },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  try {
    const decoded = await verifyClientDataBearerToken(request);
    if (!decoded?.uid) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const base = getIntegrationsBaseUrl();
    return NextResponse.json({
      success: true,
      integrationsBaseUrl: base || null,
      redirects: {
        shopify: base ? `${base}/dashboard/integrations/shopify/callback` : null,
        etsy: (() => {
          try {
            return getEtsyRedirectUri();
          } catch {
            return null;
          }
        })(),
        tiktok: (() => {
          try {
            return getTikTokRedirectUri();
          } catch {
            return null;
          }
        })(),
        amazon: (() => {
          try {
            return getAmazonRedirectUri();
          } catch {
            return null;
          }
        })(),
        shipstationWebhook: base
          ? `${base}/api/integrations/shipstation/webhook?token=TOKEN`
          : null,
      },
      note:
        "Register these URLs once in each developer portal. Partner product UI stays on their domain; OAuth/webhooks use this shared host (Option A).",
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load integration URLs" },
      { status: 500 }
    );
  }
}
