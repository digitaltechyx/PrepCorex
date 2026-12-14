import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdminOrPartnerOperator } from "@/lib/api-admin-auth";
import {
  INTEGRATION_PLATFORMS,
  type IntegrationPlatformId,
} from "@/lib/integration-permissions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Safety cap on org users scanned for a partner overview (one-shot, no polling). */
const PARTNER_OVERVIEW_USER_LIMIT = 500;

type PlatformCounts = Record<IntegrationPlatformId, number>;

type AdminIntegrationUserRow = {
  uid: string;
  email: string;
  displayName: string;
  clientId: string;
  counts: PlatformCounts;
  totalConnections: number;
};

type PlatformStat = {
  id: IntegrationPlatformId;
  connectionCount: number;
  userCount: number;
};

type AdminConnectionRow = {
  platform: IntegrationPlatformId;
  connectionId: string;
  uid: string;
  userEmail: string;
  userDisplayName: string;
  clientId: string;
  label: string;
  sublabel: string;
  connectedAt: { seconds: number } | string | null;
};

const PLATFORM_COLLECTIONS: { platform: IntegrationPlatformId; group: string }[] = [
  { platform: "shopify", group: "shopifyConnections" },
  { platform: "ebay", group: "ebayConnections" },
  { platform: "amazon", group: "amazonConnections" },
  { platform: "tiktok", group: "tiktokConnections" },
  { platform: "etsy", group: "etsyConnections" },
  { platform: "woocommerce", group: "woocommerceConnections" },
  { platform: "shipstation", group: "shipstationConnections" },
  { platform: "veeqo", group: "veeqoConnections" },
];

function emptyPlatformCounts(): PlatformCounts {
  return INTEGRATION_PLATFORMS.reduce((acc, p) => {
    acc[p.id] = 0;
    return acc;
  }, {} as PlatformCounts);
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function connectionLabel(
  platform: IntegrationPlatformId,
  data: Record<string, unknown>
): { label: string; sublabel: string } {
  switch (platform) {
    case "shopify": {
      const shop = String(data.shop ?? "");
      const shopName = String(data.shopName ?? "");
      return {
        label: shopName || shop || "Shopify store",
        sublabel: shop || "",
      };
    }
    case "ebay":
      return {
        label: String(data.environment ?? "eBay account"),
        sublabel: "Seller account",
      };
    case "amazon": {
      const storeName = String(data.storeName ?? data.businessName ?? "");
      const spId = String(data.sellingPartnerId ?? "");
      const env = String(data.environment ?? "");
      return {
        label: storeName || spId || "Amazon seller",
        sublabel: env ? `${env}${spId ? ` · ${spId}` : ""}` : spId,
      };
    }
    case "tiktok":
      return {
        label: String(data.shopName ?? data.sellerName ?? "TikTok Shop"),
        sublabel: String(data.shopId ?? data.region ?? ""),
      };
    case "etsy":
      return {
        label: String(data.shopName ?? "Etsy Shop"),
        sublabel: String(data.shopId ?? ""),
      };
    case "woocommerce":
      return {
        label: String(data.accountLabel ?? "WooCommerce"),
        sublabel: String(data.storeUrl ?? ""),
      };
    case "shipstation":
      return {
        label: String(data.accountLabel ?? "ShipStation"),
        sublabel: data.apiKeyHint ? `Key ${String(data.apiKeyHint)}` : "API account",
      };
    case "veeqo":
      return {
        label: String(data.accountLabel ?? "Veeqo"),
        sublabel: data.apiKeyHint ? `Key ${String(data.apiKeyHint)}` : "API account",
      };
    default:
      return { label: "Connection", sublabel: "" };
  }
}

function parseConnectedAt(raw: unknown): AdminConnectionRow["connectedAt"] {
  if (!raw) return null;
  if (typeof raw === "string") return raw;
  if (typeof raw === "object" && raw !== null && "seconds" in raw) {
    const s = (raw as { seconds?: number }).seconds;
    if (typeof s === "number") return { seconds: s };
  }
  return null;
}

function userMetaFromData(data: Record<string, unknown>) {
  const email = String(data.email ?? data.userEmail ?? "");
  return {
    email,
    displayName: String(
      data.displayName ?? data.name ?? data.fullName ?? email.split("@")[0] ?? "User"
    ),
    clientId: String(data.clientId ?? ""),
  };
}

/** Platform scope: every connection in the project (collection-group scan). */
async function loadPlatformConnectionDocs(db: ReturnType<typeof adminDb>) {
  // Isolate failures per platform so one missing index / timeout cannot 500 the whole hub.
  return Promise.all(
    PLATFORM_COLLECTIONS.map(async ({ group }) => {
      try {
        const snap = await db.collectionGroup(group).get();
        return snap.docs;
      } catch (err) {
        console.error(`[admin/integrations/overview] collectionGroup(${group}) failed`, err);
        return [];
      }
    })
  );
}

/**
 * Partner scope: only connections owned by users in the partner's organization.
 * Reads each org user's connection subcollections directly — never a platform-wide
 * collection-group scan.
 */
async function loadPartnerConnectionDocs(
  db: ReturnType<typeof adminDb>,
  organizationId: string
) {
  const usersSnap = await db
    .collection("users")
    .where("organizationId", "==", organizationId)
    .limit(PARTNER_OVERVIEW_USER_LIMIT)
    .get();
  const orgUserDocs = usersSnap.docs;
  const docsByPlatform: (typeof orgUserDocs)[] = PLATFORM_COLLECTIONS.map(() => []);

  for (const userGroup of chunk(orgUserDocs, 10)) {
    await Promise.all(
      userGroup.flatMap((userDoc) =>
        PLATFORM_COLLECTIONS.map(async ({ group }, idx) => {
          try {
            const snap = await userDoc.ref.collection(group).get();
            docsByPlatform[idx].push(...snap.docs);
          } catch (err) {
            console.error(
              `[admin/integrations/overview] partner ${group} read failed for user ${userDoc.id}`,
              err
            );
          }
        })
      )
    );
  }

  return { docsByPlatform, orgUserDocs };
}

/**
 * GET: overview of client integration connections.
 * Platform admin/sub_admin → all clients. White-label partner operators → their org's users only.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const partnerOrgId = auth.scope === "partner" ? auth.organizationId : null;

  try {
    const db = adminDb();
    let platformDocs: Awaited<ReturnType<typeof loadPlatformConnectionDocs>>;
    let orgUserDocs: Awaited<ReturnType<typeof loadPartnerConnectionDocs>>["orgUserDocs"] | null =
      null;
    if (partnerOrgId) {
      const scoped = await loadPartnerConnectionDocs(db, partnerOrgId);
      platformDocs = scoped.docsByPlatform;
      orgUserDocs = scoped.orgUserDocs;
    } else {
      platformDocs = await loadPlatformConnectionDocs(db);
    }

    const userCounts = new Map<string, PlatformCounts>();
    const platformStats = INTEGRATION_PLATFORMS.reduce(
      (acc, p) => {
        acc[p.id] = { connectionCount: 0, userIds: new Set<string>() };
        return acc;
      },
      {} as Record<IntegrationPlatformId, { connectionCount: number; userIds: Set<string> }>
    );

    const connections: AdminConnectionRow[] = [];
    const uidSet = new Set<string>();

    platformDocs.forEach((docs, idx) => {
      const { platform } = PLATFORM_COLLECTIONS[idx];
      for (const d of docs) {
        const userRef = d.ref.parent.parent;
        if (!userRef || userRef.id === "_") continue;
        const uid = userRef.id;
        uidSet.add(uid);

        const cur = userCounts.get(uid) ?? emptyPlatformCounts();
        cur[platform] += 1;
        userCounts.set(uid, cur);

        const stat = platformStats[platform];
        stat.connectionCount += 1;
        stat.userIds.add(uid);

        const data = d.data() as Record<string, unknown>;
        const { label, sublabel } = connectionLabel(platform, data);
        connections.push({
          platform,
          connectionId: d.id,
          uid,
          userEmail: "",
          userDisplayName: "",
          clientId: "",
          label,
          sublabel,
          connectedAt: parseConnectedAt(data.connectedAt),
        });
      }
    });

    const uids = [...uidSet];
    const userMeta = new Map<
      string,
      { email: string; displayName: string; clientId: string }
    >();

    if (orgUserDocs) {
      // Partner scope: org user docs are already loaded — no extra reads.
      for (const snap of orgUserDocs) {
        userMeta.set(snap.id, userMetaFromData(snap.data() as Record<string, unknown>));
      }
    } else if (uids.length > 0) {
      const refs = uids.map((uid) => db.collection("users").doc(uid));
      for (const group of chunk(refs, 10)) {
        const batch = await db.getAll(...group);
        for (const snap of batch) {
          if (!snap.exists) continue;
          userMeta.set(snap.id, userMetaFromData(snap.data() as Record<string, unknown>));
        }
      }
    }

    for (const row of connections) {
      const meta = userMeta.get(row.uid);
      if (meta) {
        row.userEmail = meta.email;
        row.userDisplayName = meta.displayName;
        row.clientId = meta.clientId;
      }
    }

    connections.sort((a, b) => {
      const nameCmp = a.userDisplayName.localeCompare(b.userDisplayName, undefined, {
        sensitivity: "base",
      });
      if (nameCmp !== 0) return nameCmp;
      return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
    });

    const users: AdminIntegrationUserRow[] = [];
    for (const [uid, counts] of userCounts) {
      const meta = userMeta.get(uid);
      if (!meta) continue;
      const totalConnections = INTEGRATION_PLATFORMS.reduce((sum, p) => sum + counts[p.id], 0);
      users.push({
        uid,
        email: meta.email,
        displayName: meta.displayName,
        clientId: meta.clientId,
        counts,
        totalConnections,
      });
    }
    users.sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" }));

    const platforms: PlatformStat[] = INTEGRATION_PLATFORMS.map((p) => ({
      id: p.id,
      connectionCount: platformStats[p.id].connectionCount,
      userCount: platformStats[p.id].userIds.size,
    }));

    const totalConnections = platforms.reduce((sum, p) => sum + p.connectionCount, 0);
    const livePlatformsWithConnections = platforms.filter((p) => p.connectionCount > 0).length;

    return NextResponse.json({
      totalConnections,
      totalUsersWithIntegrations: users.length,
      livePlatformsWithConnections,
      platforms,
      connections,
      users,
    });
  } catch (err: unknown) {
    console.error("[admin/integrations/overview GET]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}
