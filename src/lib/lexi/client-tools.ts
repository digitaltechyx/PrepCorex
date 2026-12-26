import { randomUUID } from "crypto";
import type OpenAI from "openai";
import { resolveLexiClient, resolveLexiClientForInbound } from "@/lib/lexi/access";
import { lexiGenerateReport } from "@/lib/lexi/generate-report";
import {
  lexiFindProducts,
  lexiGetInboundRequest,
  lexiGetOutboundRequest,
  lexiListPending,
  lexiLookupClientRecords,
  lexiSummarizeInventory,
} from "@/lib/lexi/read-tools";
import { prepareLexiOutboundCreate } from "@/lib/lexi/outbound-create-server";
import { buildInboundBulkTemplateCsv } from "@/lib/inbound-bulk-import";
import { buildOutboundBulkTemplateCsv } from "@/lib/outbound-bulk-import";
import { adminDb } from "@/lib/firebase-admin";
import { hasFeature } from "@/lib/permissions";
import type {
  LexiCancelPayload,
  LexiInboundCreatePayload,
  LexiInboundUpdatePayload,
  LexiPendingAction,
  LexiReportAttachment,
} from "@/lib/lexi/types";
import type { InventoryItem, UserProfile } from "@/types";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";

const uidProp = {
  type: "string" as const,
  description: "Always the signed-in client's Firebase uid",
};

export const LEXI_CLIENT_OPENAI_TOOLS: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "find_products",
      description:
        "Search this client's inventory by name or SKU (read-only). Returns up to 15 matches for picking a productId — NEVER treat the list length as total SKU count. For totals use summarize_inventory.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          query: { type: "string" },
        },
        required: ["clientUserId", "query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "summarize_inventory",
      description:
        "Full accurate inventory summary for this client (read-only): totalSkus, totalUnits, inStockSkus, outOfStockSkus, plus expiry fields (expiredSkuCount, expiringSoonSkuCount, expiredExamples, expiringSoonExamples, productsWithExpiry). Default = warehouse Inventory page only (excludes marketplace Other Resources). Always call this for My inventory / how many SKUs / stock counts / out of stock / expired or expiring products.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          includeMarketplace: {
            type: "boolean",
            description:
              "Default false. Set true only if the client explicitly asks to include marketplace / Other Resources (Shopify, eBay, Amazon, etc.).",
          },
          expiringWithinDays: {
            type: "number",
            description:
              "Days ahead to treat as expiring soon (default 30). Use for “expiring soon / coming up” questions.",
          },
        },
        required: ["clientUserId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_bulk_import_template",
      description:
        "Provide the PrepCorex bulk CSV template for inbound or outbound (permission-gated). Ask the client which template they want first. Returns a downloadable CSV when allowed.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          templateType: {
            type: "string",
            enum: ["inbound", "outbound"],
            description: "inbound = inventory bulk CSV; outbound = shipment bulk CSV",
          },
        },
        required: ["clientUserId", "templateType"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_inbound_request",
      description: "Get this client's inbound request by id or product name.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          requestId: { type: "string" },
          productName: { type: "string" },
        },
        required: ["clientUserId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_outbound_request",
      description: "Get this client's outbound request by id or product name.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          requestId: { type: "string" },
          productName: { type: "string" },
        },
        required: ["clientUserId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_pending_requests",
      description:
        "List this client's pending requests. Returns sections with professional headings (inbounds, outbounds, returns, dispose, refunds, etc.). Follow replyFormat when presenting.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
        },
        required: ["clientUserId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "lookup_client_records",
      description:
        "Read-only lookup of this client's profile, inventory, invoices, shipped, restock history, returns, or purchased shipping labels (Buy Labels). Profile shipmentAddress is the Dashboard shipment address only (default inbound warehouse) — never list old warehouses. Use topic labels for label purchase counts/status — never send the client to Invoices for labels.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          topic: {
            type: "string",
            enum: [
              "profile",
              "inventory",
              "invoices",
              "shipped",
              "restock_history",
              "returns",
              "labels",
            ],
          },
          query: { type: "string" },
        },
        required: ["clientUserId", "topic"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_report",
      description:
        "Generate a CSV for THIS client only (read-only). ALWAYS call before answering report/total questions (including unpaid / pending amount to pay). Pick reportType EXACTLY: invoices, inbound, outbound, buy_labels, returns, dispose, restock, affiliate, inventory. For invoices/pending amount: use period all_time unless they named a month/range; cite pendingInvoiceCount + totalPendingAmount. Never mention CRM. Never mix types. For custom day ranges (e.g. sep 1 to dec 5) set from+to as YYYY-MM-DD using the CURRENT calendar year unless the user typed a year — never invent 2023/2024. For whole months use period september/october/YYYY-MM. inventory period = products whose dateAdded/receivingDate falls in range (not a stock snapshot of all units). Summarize ONLY named metric fields; sampleRows are illustrations (sampleOnly). For outbound use shippedCount+unitsShipped (not activityRowCount alone).",
      parameters: {
        type: "object",
        properties: {
          reportType: {
            type: "string",
            enum: [
              "invoices",
              "inbound",
              "outbound",
              "buy_labels",
              "returns",
              "dispose",
              "restock",
              "affiliate",
              "inventory",
              "overview",
              "financial",
              "operations",
            ],
          },
          period: {
            type: "string",
            description:
              "Preset (this_month, last_month, all_time, …), month name/YYYY-MM (september, 2026-09), OR a day range phrase like 'sep1 to dec 5' / 'sep 1 to dec 5'. Default year = current year when omitted.",
          },
          from: {
            type: "string",
            description:
              "Start date YYYY-MM-DD or YYYY-MM. For 'sep 1 to dec 5' use current-year 09-01 with matching to. Prefer from+to together for day ranges.",
          },
          to: {
            type: "string",
            description: "End date YYYY-MM-DD or YYYY-MM (current year unless user specified a year)",
          },
          clientUserId: uidProp,
          clientUserName: { type: "string" },
        },
        required: ["reportType", "clientUserId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_inbound_create",
      description:
        "Propose creating pending product inbound(s) for this client (requires Confirm). Prefer [LEXI_FORM:inbound_create]. Pass lines[] for multi-product (one pending request per line). Single-product can use top-level productName/quantity/productSubType. Photos / box / pallet / container / variants: guide to Inventory UI.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          lines: {
            type: "array",
            description: "One or more products — each becomes its own pending inbound",
            items: {
              type: "object",
              properties: {
                productName: { type: "string" },
                sku: { type: "string" },
                quantity: { type: "number" },
                productSubType: { type: "string", enum: ["new", "restock"] },
                productId: { type: "string", description: "Required for restock" },
                retailIdentifier: { type: "string" },
                expiryDate: { type: "string" },
                unitLengthIn: { type: "number" },
                unitWidthIn: { type: "number" },
                unitHeightIn: { type: "number" },
                unitWeightLb: { type: "number" },
              },
              required: ["productName", "quantity", "productSubType"],
            },
          },
          productName: { type: "string", description: "Single-product fallback when lines omitted" },
          sku: { type: "string", description: "Optional — can add later from Inventory" },
          quantity: { type: "number" },
          productSubType: { type: "string", enum: ["new", "restock"] },
          productId: { type: "string", description: "Required for restock — from find_products" },
          remarks: { type: "string" },
          retailIdentifier: { type: "string", description: "Optional UPC / EAN / FNSKU / ASIN" },
          expiryDate: {
            type: "string",
            description: "Optional lot/shelf expiry YYYY-MM-DD (ask when product has shelf life)",
          },
          trackingNumber: { type: "string" },
          carrier: { type: "string" },
          unitLengthIn: { type: "number" },
          unitWidthIn: { type: "number" },
          unitHeightIn: { type: "number" },
          unitWeightLb: { type: "number" },
        },
        required: ["clientUserId", "clientUserName"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_inbound_update",
      description:
        "Propose updating a PENDING inbound request (requires Confirm). Use this when the client wants to change fields (unit size/weight, expiry, SKU, qty, retail id, remarks, product name). Do NOT tell them to cancel and recreate. Look up the request first. Only pass fields that should change.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          requestId: { type: "string" },
          productName: { type: "string", description: "Current product name for Confirm summary" },
          productNameNew: { type: "string", description: "New product name when renaming" },
          sku: { type: "string" },
          quantity: { type: "number" },
          retailIdentifier: { type: "string" },
          expiryDate: { type: "string", description: "YYYY-MM-DD or empty to clear" },
          remarks: { type: "string" },
          unitLengthIn: { type: "number" },
          unitWidthIn: { type: "number" },
          unitHeightIn: { type: "number" },
          unitWeightLb: { type: "number" },
        },
        required: ["clientUserId", "clientUserName", "requestId", "productName"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_inbound_cancel",
      description: "Propose cancelling a pending inbound request (requires Confirm + reason).",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          requestId: { type: "string" },
          productName: { type: "string" },
          reason: { type: "string" },
        },
        required: ["clientUserId", "clientUserName", "requestId", "productName", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_outbound_create",
      description:
        "Propose creating a pending product outbound (requires Confirm). Prefer opening [LEXI_FORM:outbound_create] or guided UI. Required: lines, service, shipmentPreference. Pricing uses the client's assigned pricing profile (productType defaults to Standard). Optional: shippingDate, shipTo, remarks, bubbleWrapFeet, stickerRemovalItems, warningLabels, labelUrl.",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          service: { type: "string" },
          shipmentPreference: { type: "string", enum: ["box", "pallet"] },
          productType: { type: "string", enum: ["Standard", "Custom"] },
          shippingDate: { type: "string", description: "YYYY-MM-DD shipping date" },
          customDimensions: { type: "string" },
          shipTo: { type: "string" },
          remarks: { type: "string" },
          bubbleWrapFeet: { type: "number" },
          stickerRemovalItems: { type: "number" },
          warningLabels: { type: "number" },
          labelUrl: {
            type: "string",
            description: "Optional shipping label URL(s), comma-separated when multiple",
          },
          fbaLabelWorkflow: { type: "boolean" },
          lines: {
            type: "array",
            items: {
              type: "object",
              properties: {
                productId: { type: "string" },
                productName: { type: "string" },
                sku: { type: "string" },
                quantity: { type: "number" },
                packOf: { type: "number" },
              },
              required: ["productId", "productName", "quantity", "packOf"],
            },
          },
        },
        required: ["clientUserId", "clientUserName", "service", "shipmentPreference", "lines"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_outbound_cancel",
      description: "Propose cancelling a pending outbound request and restoring stock (requires Confirm + reason).",
      parameters: {
        type: "object",
        properties: {
          clientUserId: uidProp,
          clientUserName: { type: "string" },
          requestId: { type: "string" },
          productName: { type: "string" },
          reason: { type: "string" },
        },
        required: ["clientUserId", "clientUserName", "requestId", "productName", "reason"],
      },
    },
  },
];

function compactPayload<T extends LexiPendingAction["payload"]>(payload: T): T {
  const out = { ...(payload as Record<string, unknown>) };
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) delete out[key];
  }
  return out as T;
}

function pending(
  type: LexiPendingAction["type"],
  summary: string,
  payload: LexiPendingAction["payload"]
): { toolResult: string; pendingAction: LexiPendingAction } {
  return {
    toolResult: JSON.stringify({ proposed: true, summary, awaitingConfirmation: true }),
    pendingAction: { id: randomUUID(), type, summary, payload: compactPayload(payload) },
  };
}

/** Force every tool call onto the signed-in client uid. */
export function forceLexiClientSelfArgs(
  args: Record<string, unknown>,
  client: UserProfile
): Record<string, unknown> {
  return {
    ...args,
    clientUserId: client.uid,
    clientUserName: String(client.name || client.email || client.uid),
  };
}

export async function runLexiClientTool(
  clientProfile: UserProfile,
  name: string,
  rawArgs: Record<string, unknown>
): Promise<{
  toolResult: string;
  pendingAction?: LexiPendingAction;
  report?: LexiReportAttachment;
}> {
  const args = forceLexiClientSelfArgs(rawArgs, clientProfile);
  const selfUid = String(clientProfile.uid);
  const selfName = String(clientProfile.name || clientProfile.email || selfUid);

  switch (name) {
    case "find_products": {
      const results = await lexiFindProducts(clientProfile, selfUid, String(args.query ?? ""));
      return {
        toolResult: JSON.stringify({
          clientUserId: selfUid,
          products: results,
          matchCount: results.length,
          note: "Search matches only (max 15). For total SKUs / units call summarize_inventory.",
        }),
      };
    }
    case "summarize_inventory": {
      const summary = await lexiSummarizeInventory(clientProfile, selfUid, {
        includeMarketplace: args.includeMarketplace === true,
        expiringWithinDays:
          args.expiringWithinDays != null ? Number(args.expiringWithinDays) : undefined,
      });
      return { toolResult: JSON.stringify(summary) };
    }
    case "get_bulk_import_template": {
      const templateType = String(args.templateType || "").trim().toLowerCase();
      if (templateType === "inbound") {
        const allowed =
          hasFeature(clientProfile, "csv_import_inbound") ||
          hasFeature(clientProfile, "view_inventory");
        if (!allowed) {
          return {
            toolResult: JSON.stringify({
              error: "You do not have permission to download the inbound bulk template.",
              uiPath: "Inventory → Inbound Shipment → CSV import (if enabled for your account)",
            }),
          };
        }
        const csv = buildInboundBulkTemplateCsv();
        return {
          toolResult: JSON.stringify({
            templateType: "inbound",
            filename: "inbound-inventory-template.csv",
            allowed: true,
            note: "A Download CSV button appears in chat — tell the client to use that button. Do NOT invent markdown or sandbox download links. Then upload via Inventory → Inbound Shipment → bulk/CSV import.",
            uiPath: "Inventory → Inbound Shipment",
          }),
          report: {
            title: "Inbound bulk template",
            filename: "inbound-inventory-template.csv",
            csv,
          },
        };
      }
      if (templateType === "outbound") {
        const allowed =
          hasFeature(clientProfile, "csv_import_outbound") ||
          hasFeature(clientProfile, "create_shipment");
        if (!allowed) {
          return {
            toolResult: JSON.stringify({
              error: "You do not have permission to download the outbound bulk template.",
              uiPath: "Outbound Shipment → bulk import (if enabled for your account)",
            }),
          };
        }
        const snap = await adminDb().collection(`users/${selfUid}/inventory`).get();
        const inventory = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<InventoryItem, "id">),
        })) as InventoryItem[];
        const csv = buildOutboundBulkTemplateCsv(inventory);
        return {
          toolResult: JSON.stringify({
            templateType: "outbound",
            filename: "outbound-shipment-template.csv",
            allowed: true,
            productRows: inventory.length,
            note: "A Download CSV button appears in chat — tell the client to use that button. Do NOT invent markdown or sandbox download links. Products are prefilled where eligible. Upload via Outbound Shipment → bulk import.",
            uiPath: "Outbound Shipment → Create shipment with labels → Bulk import",
          }),
          report: {
            title: "Outbound bulk template",
            filename: "outbound-shipment-template.csv",
            csv,
          },
        };
      }
      return {
        toolResult: JSON.stringify({
          error: 'templateType must be "inbound" or "outbound". Ask the client which they need.',
        }),
      };
    }
    case "get_inbound_request": {
      const client = await resolveLexiClientForInbound(clientProfile, {
        clientUserId: selfUid,
        clientUserName: selfName,
        requestId: args.requestId ? String(args.requestId) : undefined,
      });
      if (client.uid !== selfUid) {
        return { toolResult: JSON.stringify({ error: "You can only view your own inbound requests." }) };
      }
      const result = await lexiGetInboundRequest(
        clientProfile,
        selfUid,
        args.requestId ? String(args.requestId) : undefined,
        args.productName ? String(args.productName) : undefined
      );
      return { toolResult: JSON.stringify({ clientUserId: selfUid, request: result }) };
    }
    case "get_outbound_request": {
      const result = await lexiGetOutboundRequest(
        clientProfile,
        selfUid,
        args.requestId ? String(args.requestId) : undefined,
        args.productName ? String(args.productName) : undefined
      );
      return { toolResult: JSON.stringify({ clientUserId: selfUid, request: result }) };
    }
    case "list_pending_requests": {
      const pendingLists = await lexiListPending(clientProfile, selfUid);
      return {
        toolResult: JSON.stringify({
          ...pendingLists,
          clientUserId: selfUid,
          clientUserName: selfName,
        }),
      };
    }
    case "lookup_client_records": {
      const records = await lexiLookupClientRecords(
        clientProfile,
        selfUid,
        String(args.topic ?? "profile"),
        args.query ? String(args.query) : undefined
      );
      return {
        toolResult: JSON.stringify({ clientUserId: selfUid, clientUserName: selfName, records }),
      };
    }
    case "lookup_outbound_billing": {
      // Client Lexi must not discuss internal CRM / outbound billing modes.
      return {
        toolResult: JSON.stringify({
          error:
            "This lookup is not available in client Lexi. For unpaid / pending amount to pay, call generate_report with reportType invoices (period all_time unless they named a month) and cite pendingInvoiceCount + totalPendingAmount. Speak only about PrepCorex invoices.",
        }),
      };
    }
    case "generate_report": {
      try {
        const generated = await lexiGenerateReport(clientProfile, {
          reportType: String(args.reportType ?? "inventory"),
          period: args.period ? String(args.period) : undefined,
          from: args.from ? String(args.from) : undefined,
          to: args.to ? String(args.to) : undefined,
          clientUserId: selfUid,
          clientUserName: selfName,
        });
        return { toolResult: JSON.stringify(generated.summary), report: generated.report };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not generate that report.";
        return { toolResult: JSON.stringify({ error: message }) };
      }
    }
    case "propose_inbound_create": {
      await resolveLexiClient(clientProfile, selfUid, selfName);

      const rawLines = Array.isArray(args.lines) ? args.lines : null;
      const lines =
        rawLines && rawLines.length > 0
          ? rawLines.map((row) => {
              const line = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
              const productSubType = line.productSubType === "restock" ? "restock" : "new";
              return {
                productName: String(line.productName || "").trim(),
                sku: line.sku ? String(line.sku) : undefined,
                quantity: Number(line.quantity),
                productSubType: productSubType as "new" | "restock",
                productId: line.productId ? String(line.productId) : undefined,
                retailIdentifier: line.retailIdentifier
                  ? String(line.retailIdentifier)
                  : undefined,
                expiryDate: line.expiryDate ? String(line.expiryDate) : undefined,
                unitLengthIn: line.unitLengthIn != null ? Number(line.unitLengthIn) : undefined,
                unitWidthIn: line.unitWidthIn != null ? Number(line.unitWidthIn) : undefined,
                unitHeightIn: line.unitHeightIn != null ? Number(line.unitHeightIn) : undefined,
                unitWeightLb: line.unitWeightLb != null ? Number(line.unitWeightLb) : undefined,
              };
            })
          : [
              {
                productName: String(args.productName || "").trim(),
                sku: args.sku ? String(args.sku) : undefined,
                quantity: Number(args.quantity),
                productSubType: (args.productSubType === "restock" ? "restock" : "new") as
                  | "new"
                  | "restock",
                productId: args.productId ? String(args.productId) : undefined,
                retailIdentifier: args.retailIdentifier
                  ? String(args.retailIdentifier)
                  : undefined,
                expiryDate: args.expiryDate ? String(args.expiryDate) : undefined,
                unitLengthIn: args.unitLengthIn != null ? Number(args.unitLengthIn) : undefined,
                unitWidthIn: args.unitWidthIn != null ? Number(args.unitWidthIn) : undefined,
                unitHeightIn: args.unitHeightIn != null ? Number(args.unitHeightIn) : undefined,
                unitWeightLb: args.unitWeightLb != null ? Number(args.unitWeightLb) : undefined,
              },
            ];

      if (lines.length === 0) {
        return { toolResult: JSON.stringify({ error: "Add at least one product line." }) };
      }
      for (const [index, line] of lines.entries()) {
        if (!line.productName) {
          return {
            toolResult: JSON.stringify({ error: `Product name is required on line ${index + 1}.` }),
          };
        }
        if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
          return {
            toolResult: JSON.stringify({
              error: `Quantity must be greater than 0 on line ${index + 1}.`,
            }),
          };
        }
        if (line.productSubType === "restock" && !String(line.productId || "").trim()) {
          return {
            toolResult: JSON.stringify({
              error: `Restock requires productId on line ${index + 1}.`,
            }),
          };
        }
      }

      const first = lines[0];
      const payload: LexiInboundCreatePayload = {
        clientUserId: selfUid,
        clientUserName: selfName,
        lines,
        // Keep first line mirrored for older confirm UIs / audits.
        productName: first.productName,
        sku: first.sku,
        quantity: first.quantity,
        productSubType: first.productSubType,
        productId: first.productId,
        remarks: args.remarks ? String(args.remarks) : undefined,
        retailIdentifier: args.retailIdentifier ? String(args.retailIdentifier) : undefined,
        expiryDate: args.expiryDate ? String(args.expiryDate) : undefined,
        trackingNumber: args.trackingNumber ? String(args.trackingNumber) : undefined,
        carrier: args.carrier ? String(args.carrier) : undefined,
        unitLengthIn: args.unitLengthIn != null ? Number(args.unitLengthIn) : undefined,
        unitWidthIn: args.unitWidthIn != null ? Number(args.unitWidthIn) : undefined,
        unitHeightIn: args.unitHeightIn != null ? Number(args.unitHeightIn) : undefined,
        unitWeightLb: args.unitWeightLb != null ? Number(args.unitWeightLb) : undefined,
      };

      const lineSummary = lines
        .map((line) => `${line.quantity} × ${line.productName}`)
        .join("; ");
      const extras = [
        payload.trackingNumber ? `tracking ${payload.trackingNumber}` : null,
        lines.length > 1 ? `${lines.length} requests` : null,
      ].filter(Boolean);

      return pending(
        "inbound_create",
        `Create inbound: ${lineSummary}${extras.length ? ` (${extras.join(" · ")})` : ""}`,
        payload
      );
    }
    case "propose_inbound_update": {
      const requestId = String(args.requestId ?? "").trim();
      const request = await lexiGetInboundRequest(clientProfile, selfUid, requestId);
      if (!request) {
        return { toolResult: JSON.stringify({ error: `Inbound #${requestId} not found.` }) };
      }
      if (String(request.status ?? "").toLowerCase() !== "pending") {
        return {
          toolResult: JSON.stringify({
            error: `Inbound #${requestId} is "${request.status}" — only pending requests can be updated.`,
          }),
        };
      }
      const payload: LexiInboundUpdatePayload = {
        clientUserId: selfUid,
        clientUserName: selfName,
        requestId,
        productName: String(args.productName || request.productName || ""),
        productNameNew: args.productNameNew != null ? String(args.productNameNew) : undefined,
        sku: args.sku !== undefined ? String(args.sku) : undefined,
        quantity: args.quantity != null ? Number(args.quantity) : undefined,
        retailIdentifier:
          args.retailIdentifier !== undefined ? String(args.retailIdentifier) : undefined,
        expiryDate: args.expiryDate !== undefined ? String(args.expiryDate) : undefined,
        remarks: args.remarks !== undefined ? String(args.remarks) : undefined,
        unitLengthIn: args.unitLengthIn != null ? Number(args.unitLengthIn) : undefined,
        unitWidthIn: args.unitWidthIn != null ? Number(args.unitWidthIn) : undefined,
        unitHeightIn: args.unitHeightIn != null ? Number(args.unitHeightIn) : undefined,
        unitWeightLb: args.unitWeightLb != null ? Number(args.unitWeightLb) : undefined,
      };
      const changeBits = [
        payload.productNameNew ? `name → ${payload.productNameNew}` : null,
        payload.sku !== undefined ? (payload.sku ? `SKU ${payload.sku}` : "SKU clear") : null,
        payload.quantity != null ? `qty ${payload.quantity}` : null,
        payload.expiryDate !== undefined
          ? payload.expiryDate
            ? `expiry ${payload.expiryDate}`
            : "expiry clear"
          : null,
        payload.retailIdentifier !== undefined
          ? payload.retailIdentifier
            ? `retail ${payload.retailIdentifier}`
            : "retail clear"
          : null,
        payload.unitLengthIn != null ||
        payload.unitWidthIn != null ||
        payload.unitHeightIn != null ||
        payload.unitWeightLb != null
          ? `unit ${[payload.unitLengthIn, payload.unitWidthIn, payload.unitHeightIn]
              .filter((n) => n != null)
              .join("×")}${payload.unitWeightLb != null ? ` ${payload.unitWeightLb}lb` : ""}`
          : null,
        payload.remarks !== undefined ? "remarks" : null,
      ].filter(Boolean);
      if (changeBits.length === 0) {
        return {
          toolResult: JSON.stringify({
            error:
              "Pass at least one field to change (e.g. unitLengthIn, unitWidthIn, unitHeightIn, unitWeightLb).",
          }),
        };
      }
      return pending(
        "inbound_update",
        `Update pending inbound #${requestId} (${payload.productName}): ${changeBits.join(" · ")}`,
        payload
      );
    }
    case "propose_inbound_cancel": {
      const requestId = String(args.requestId ?? "").trim();
      const request = await lexiGetInboundRequest(clientProfile, selfUid, requestId);
      if (!request) {
        return { toolResult: JSON.stringify({ error: `Inbound #${requestId} not found.` }) };
      }
      if (String(request.status ?? "").toLowerCase() !== "pending") {
        return {
          toolResult: JSON.stringify({
            error: `Inbound #${requestId} is "${request.status}" — only pending requests can be cancelled.`,
          }),
        };
      }
      const reason = String(args.reason ?? "").trim();
      if (reason.length < 3) {
        return { toolResult: JSON.stringify({ error: "Cancellation reason is required." }) };
      }
      const payload: LexiCancelPayload = {
        clientUserId: selfUid,
        clientUserName: selfName,
        requestId,
        productName: String(args.productName || request.productName || ""),
        reason,
      };
      return pending(
        "inbound_cancel",
        `Cancel inbound #${requestId} (${payload.productName}): ${reason}`,
        payload
      );
    }
    case "propose_outbound_create": {
      const rawLines = Array.isArray(args.lines) ? args.lines : [];
      const linesInput = rawLines.map((row: Record<string, unknown>) => ({
        productId: String(row.productId ?? ""),
        productName: String(row.productName ?? ""),
        sku: row.sku ? String(row.sku) : undefined,
        quantity: Number(row.quantity),
        packOf: row.packOf != null ? Number(row.packOf) : 1,
      }));
      try {
        const payload = await prepareLexiOutboundCreate({
          clientUserId: selfUid,
          clientUserName: selfName,
          service: String(args.service ?? ""),
          shipmentPreference: String(args.shipmentPreference ?? ""),
          productType: args.productType ? String(args.productType) : undefined,
          shippingDate: args.shippingDate ? String(args.shippingDate) : undefined,
          customDimensions: args.customDimensions ? String(args.customDimensions) : undefined,
          shipTo: args.shipTo ? String(args.shipTo) : undefined,
          remarks: args.remarks ? String(args.remarks) : undefined,
          bubbleWrapFeet:
            args.bubbleWrapFeet != null ? Number(args.bubbleWrapFeet) : undefined,
          stickerRemovalItems:
            args.stickerRemovalItems != null ? Number(args.stickerRemovalItems) : undefined,
          warningLabels: args.warningLabels != null ? Number(args.warningLabels) : undefined,
          labelUrl: args.labelUrl ? String(args.labelUrl) : undefined,
          lines: linesInput,
        });
        const totalUnits = payload.lines.reduce(
          (sum, line) => sum + line.quantity * line.packOf,
          0
        );
        const totalPrice = payload.lines.reduce((sum, line) => sum + line.totalPrice, 0);
        const lineText = payload.lines
          .map((line) => `${line.quantity}×pack${line.packOf} ${line.productName}`)
          .join("; ");
        const extras = [
          payload.shippingDate ? `ship ${payload.shippingDate}` : null,
          payload.bubbleWrapFeet ? `bubble wrap ${payload.bubbleWrapFeet}ft` : null,
          payload.stickerRemovalItems ? `sticker removal ×${payload.stickerRemovalItems}` : null,
          payload.warningLabels ? `warning labels ×${payload.warningLabels}` : null,
          payload.labelUrl ? "labels attached" : null,
        ].filter(Boolean);
        const summary = `Create outbound: ${lineText}. ${totalUnits} units · $${totalPrice.toFixed(2)} · ${payload.service} · ${payload.shipmentPreference} · ${payload.productType || "Standard"}${extras.length ? ` · ${extras.join(" · ")}` : ""}`;
        return pending("outbound_create", summary, payload);
      } catch (error) {
        return {
          toolResult: JSON.stringify({
            error: error instanceof Error ? error.message : "Could not prepare outbound.",
          }),
        };
      }
    }
    case "propose_outbound_cancel": {
      const requestId = String(args.requestId ?? "").trim();
      const request = await lexiGetOutboundRequest(clientProfile, selfUid, requestId);
      if (!request) {
        return { toolResult: JSON.stringify({ error: `Outbound #${requestId} not found.` }) };
      }
      const status = String(request.status ?? "").toLowerCase();
      if (status !== "pending" && status !== "awaiting_label_upload") {
        return {
          toolResult: JSON.stringify({
            error: `Outbound #${requestId} is "${request.status}" — only pending requests can be cancelled.`,
          }),
        };
      }
      const reason = String(args.reason ?? "").trim();
      if (reason.length < 3) {
        return { toolResult: JSON.stringify({ error: "Cancellation reason is required." }) };
      }
      const payload: LexiCancelPayload = {
        clientUserId: selfUid,
        clientUserName: selfName,
        requestId,
        productName: String(args.productName || request.productName || ""),
        reason,
      };
      return pending(
        "outbound_cancel",
        `Cancel outbound #${requestId} (${payload.productName}): ${reason}`,
        payload
      );
    }
    default:
      return {
        toolResult: JSON.stringify({
          error: isWhiteLabelOrganizationId(clientProfile.organizationId)
            ? `Tool "${name}" is not available in client Lexi. Ask the sales team for help if needed.`
            : `Tool "${name}" is not available in client Lexi. Ask PrepCorex admin for help if needed.`,
        }),
      };
  }
}
