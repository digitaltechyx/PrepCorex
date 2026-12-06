"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  Loader2,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PanelRight,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { LexiMarkdown } from "@/components/admin/lexi/lexi-markdown";
import {
  LexiInboundCreateForm,
  LexiReportGenerateForm,
} from "@/components/dashboard/lexi/lexi-create-forms";
import { LexiOutboundGuidedWizard } from "@/components/dashboard/lexi/lexi-outbound-guided-wizard";
import { CreateShipmentWithLabelsForm } from "@/components/dashboard/create-shipment-with-labels-form";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { useCollection } from "@/hooks/use-collection";
import { useLexiVoiceInput } from "@/hooks/use-lexi-voice-input";
import { auth } from "@/lib/firebase";
import { isIntegrationInventorySource } from "@/lib/integration-inventory-sources";
import {
  isClearlyInboundRequest,
  parseInboundIntent,
  type ParsedInboundIntent,
} from "@/lib/lexi/parse-inbound-intent";
import {
  parseOutboundIntent,
  type ParsedOutboundIntent,
} from "@/lib/lexi/parse-outbound-intent";
import { lexiRunClientAction } from "@/lib/lexi/run-client";
import {
  LEXI_ENDUSER_BROWSER_ACTION_TYPES,
  type LexiChatMessage,
  type LexiPendingAction,
  type LexiReportAttachment,
} from "@/lib/lexi/types";
import { hasFeature, hasRole } from "@/lib/permissions";
import type { InventoryItem } from "@/types";
import { cn } from "@/lib/utils";

type UiMessage = LexiChatMessage & {
  id: string;
  report?: LexiReportAttachment;
  /** Friendly label shown in the bubble (e.g. shortcut name). API still uses `content`. */
  displayContent?: string;
};
type LexiLayoutMode = "floating" | "drawer" | "expanded";
type LexiUiForm =
  | "report_generate"
  | "inbound_create"
  | "outbound_create"
  | "outbound_guided";

const LAYOUT_STORAGE_KEY = "prepcorex.lexi.client.layout";
const FORM_TAG_RE =
  /\[LEXI_FORM:(report_generate|inbound_create|outbound_create|outbound_guided)(?:\s+hint="([^"]*)")?\]/i;
const WELCOME =
  "Hi — I'm LEXI™, powered by PrepCorex. I can check inventory, run reports, open your full outbound form, or walk you step-by-step to create a shipment (multi-SKU) with Confirm.";

const SUGGESTIONS = [
  {
    label: "My inventory",
    prompt:
      "Call summarize_inventory (warehouse only — do not set includeMarketplace). Report exact totalSkus, totalUnits, inStockSkus, and outOfStockSkus. These match the Inventory page and exclude marketplace Other Resources. Do not use find_products list length. Then offer an inventory CSV if useful.",
    form: null as LexiUiForm | null,
  },
  {
    label: "What's pending?",
    prompt:
      "Call list_pending_requests and present my pending items professionally: open with totalPending, then markdown headings from sections (Pending inbounds, Pending outbounds, Pending product returns, dispose, refunds, etc.) with bullets under each.",
    form: null as LexiUiForm | null,
  },
  {
    label: "Create inbound",
    prompt: "Open the inbound create form.",
    form: "inbound_create" as LexiUiForm,
  },
  {
    label: "Create outbound",
    prompt: "Open the outbound create form.",
    form: "outbound_create" as LexiUiForm,
  },
  {
    label: "Ship with Lexi",
    prompt: "Help me create an outbound step by step.",
    form: "outbound_guided" as LexiUiForm,
  },
  {
    label: "Templates",
    prompt:
      "I need a bulk import template. Ask whether I want inbound or outbound, then call get_bulk_import_template for that type if I have permission, and explain how to upload it in PrepCorex.",
    form: null as LexiUiForm | null,
  },
  {
    label: "Summary",
    prompt: "Open the report form so I can pick a report type and period.",
    form: "report_generate" as LexiUiForm,
  },
] as const;

function stripFormTag(content: string): string {
  return content.replace(FORM_TAG_RE, "").trim();
}

/** Remove invented markdown download links (sandbox:/ etc.) — real CSV uses the Download button. */
function stripFakeDownloadLinks(content: string): string {
  return content
    .replace(/\[[^\]]*\]\(\s*sandbox:[^)]+\)/gi, "")
    .replace(/\[[^\]]*\]\(\s*(?:file|blob|attachment):[^)]+\)/gi, "")
    .replace(/^[ \t]*[-*•]\s*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function detectUiForm(content: string): { form: LexiUiForm; hint?: string } | null {
  const match = content.match(FORM_TAG_RE);
  if (!match?.[1]) return null;
  const kind = match[1].toLowerCase();
  if (
    kind === "report_generate" ||
    kind === "inbound_create" ||
    kind === "outbound_create" ||
    kind === "outbound_guided"
  ) {
    const hint = match[2] ? String(match[2]).trim() : undefined;
    return { form: kind, ...(hint ? { hint } : {}) };
  }
  return null;
}

function inboundBlankFormMessage(): string {
  return [
    "Opening the inbound form so you can create a pending receive request.",
    "Why the form: inbound needs product name (or restock pick), quantity, and type (new vs restock) — optional SKU, tracking, expiry, and unit size can go in the same place.",
    "Fill what’s required below, then Review & Confirm. Each product line becomes its own pending inbound.",
  ].join(" ");
}

function outboundBlankFormMessage(mode: "full" | "guided"): string {
  if (mode === "full") {
    return [
      "Opening the full outbound shipment form.",
      "Why the form: outbound needs products + quantities, service (FBA/WFS/TFS or DTC/FBM), and box vs pallet — labels and extras are optional.",
      "Complete the form below, then submit.",
    ].join(" ");
  }
  return [
    "Opening Ship with Lexi so we can finish this outbound quickly.",
    "Why the form: I still need the required shipment fields (products/qty, service, box vs pallet). Remarks and labels stay optional.",
    "I’ll prefill anything you already said — complete what’s left below, then Confirm.",
  ].join(" ");
}

function summarizeInboundIntent(intent: ParsedInboundIntent | null): string {
  if (!intent) return inboundBlankFormMessage();

  const lines =
    intent.lines?.length > 0
      ? intent.lines
      : intent.productName || intent.quantity != null
        ? [
            {
              productName: intent.productName || "",
              quantity: intent.quantity || 0,
              productSubType: intent.productSubType,
            },
          ]
        : [];

  const known: string[] = [];
  if (lines.length > 0) {
    known.push(
      lines
        .map((line) => {
          const name = line.productName?.trim() || "product (pick/name still needed)";
          const qty = line.quantity > 0 ? `× ${line.quantity}` : "× qty needed";
          return `${name} ${qty}`;
        })
        .join("; ")
    );
  }
  if (intent.productSubType) known.push(`type ${intent.productSubType}`);
  if (intent.sku) known.push(`SKU ${intent.sku}`);
  if (intent.trackingNumber) known.push(`tracking ${intent.trackingNumber}`);
  if (intent.expiryDate) known.push(`expiry ${intent.expiryDate}`);

  const missing: string[] = [];
  const needsName = lines.length === 0 || lines.some((line) => !String(line.productName || "").trim());
  const needsQty = lines.length === 0 || lines.some((line) => !(Number(line.quantity) > 0));
  if (needsName) missing.push("product name (or restock pick from inventory)");
  if (needsQty) missing.push("quantity");
  if (!intent.productSubType && lines.every((line) => !line.productSubType)) {
    missing.push("new vs restock (defaults to new if you leave it)");
  }

  const why =
    "Why the form: so you can finish required inbound fields in one place (faster and clearer than chatting field-by-field).";
  const multi =
    lines.length > 1
      ? " Each line becomes its own pending inbound request."
      : " Confirm creates a pending inbound for warehouse approval.";

  if (known.length === 0) return inboundBlankFormMessage();

  const got = `Got it — I'll use: ${known.join(" · ")}.`;
  const need =
    missing.length > 0
      ? ` Still needed: ${missing.join("; ")}.`
      : " Required product/qty look set — review optional fields (SKU, tracking, expiry) if you want them, then Confirm.";
  return `${got}${need} ${why}${multi}`;
}

function summarizeOutboundIntent(intent: ParsedOutboundIntent | null): string {
  if (!intent) return outboundBlankFormMessage("guided");

  const lineText =
    intent.lines.length > 0
      ? intent.lines
          .map(
            (line) =>
              `${line.hint || "product"} × ${line.quantity}${
                line.packOf > 1 ? ` (pack ${line.packOf})` : ""
              }`
          )
          .join("; ")
      : null;

  const known = [
    lineText,
    intent.service ? `service ${intent.service}` : null,
    intent.shipmentPreference
      ? intent.shipmentPreference === "box"
        ? "Box (SPD)"
        : "Pallet (LTL)"
      : null,
    intent.shippingDate ? `ship date ${intent.shippingDate}` : null,
  ].filter(Boolean) as string[];

  const missing: string[] = [];
  if (intent.lines.length === 0 || intent.lines.some((line) => !String(line.hint || "").trim())) {
    missing.push("product(s) from your inventory");
  }
  if (intent.lines.some((line) => !(Number(line.quantity) > 0))) {
    missing.push("quantity per product");
  }
  if (!intent.service) missing.push("service (FBA/WFS/TFS or DTC/FBM)");
  if (!intent.shipmentPreference) missing.push("Box (SPD) or Pallet (LTL)");

  const why =
    "Why the form: outbound needs those required fields to create a pending shipment — remarks and labels stay optional.";

  if (known.length === 0) return outboundBlankFormMessage("guided");

  const got = `Got it — I'll use: ${known.join(" · ")}.`;
  const need =
    missing.length > 0
      ? ` Still needed: ${missing.join("; ")}.`
      : " Required fields look covered — review anything optional below, then Confirm.";
  return `${got}${need} ${why}`;
}

function newId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function downloadReportCsv(report: LexiReportAttachment) {
  const blob = new Blob([report.csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = report.filename;
  a.click();
  URL.revokeObjectURL(url);
}

function readStoredLayout(): LexiLayoutMode {
  if (typeof window === "undefined") return "floating";
  const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
  if (raw === "drawer" || raw === "expanded" || raw === "floating") return raw;
  return "floating";
}

export function LexiClientChat() {
  const { userProfile } = useAuth();
  const enabled =
    !!userProfile &&
    hasRole(userProfile, "user") &&
    hasFeature(userProfile, "lexi_assistant");

  const [open, setOpen] = useState(false);
  const [layout, setLayout] = useState<LexiLayoutMode>("floating");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<UiMessage[]>([
    { id: newId(), role: "assistant", content: WELCOME },
  ]);
  const [pendingAction, setPendingAction] = useState<LexiPendingAction | null>(null);
  const [activeForm, setActiveForm] = useState<LexiUiForm | null>(null);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [voiceInterim, setVoiceInterim] = useState("");
  const [outboundProductHint, setOutboundProductHint] = useState("");
  const [outboundIntent, setOutboundIntent] = useState<ParsedOutboundIntent | null>(null);
  const [inboundIntent, setInboundIntent] = useState<ParsedInboundIntent | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const layoutBeforeOutboundRef = useRef<LexiLayoutMode>("floating");

  const { data: inventoryData, loading: inventoryLoading } = useCollection<InventoryItem>(
    enabled && activeForm === "outbound_create" && userProfile?.uid
      ? `users/${userProfile.uid}/inventory`
      : ""
  );

  const outboundInventory = useMemo(
    () =>
      (inventoryData || []).filter(
        (item) => !isIntegrationInventorySource((item as { source?: string }).source)
      ),
    [inventoryData]
  );

  const appendVoiceTranscript = useCallback((text: string) => {
    const piece = String(text || "").trim();
    if (!piece) return;
    setInput((prev) => {
      const base = String(prev || "").trim();
      return base ? `${base} ${piece}` : piece;
    });
  }, []);

  const {
    supported: voiceSupported,
    listening: voiceListening,
    errorMessage: voiceError,
    toggle: toggleVoice,
    stop: stopVoice,
  } = useLexiVoiceInput({
    enabled: enabled && open,
    onTranscript: appendVoiceTranscript,
    onInterim: setVoiceInterim,
  });

  useEffect(() => {
    setLayout(readStoredLayout());
  }, []);

  const setLayoutMode = useCallback((mode: LexiLayoutMode) => {
    setLayout(mode);
    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, mode);
    } catch {
      /* ignore */
    }
  }, []);

  const statusLabel = useMemo(() => {
    if (executing) return "Running confirmed action…";
    if (loading) return "Looking up your account…";
    if (pendingAction) return "Waiting for your Confirm";
    if (activeForm === "report_generate") return "Report form";
    if (activeForm === "inbound_create") return "Inbound form";
    if (activeForm === "outbound_create") return "Outbound form";
    if (activeForm === "outbound_guided") return "Outbound assistant";
    return "Online";
  }, [activeForm, executing, loading, pendingAction]);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    });
  }, []);

  const getToken = useCallback(async () => {
    const user = auth.currentUser;
    if (!user) throw new Error("You must be signed in to use LEXI.");
    return user.getIdToken();
  }, []);

  const sendToLexi = useCallback(
    async (nextMessages: UiMessage[]) => {
      setLoading(true);
      try {
        const token = await getToken();
        const res = await fetch("/api/client/lexi/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            messages: nextMessages.map(({ role, content }) => ({ role, content })),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "LEXI request failed.");

        const reply = String(data.reply ?? "");
        const detected = detectUiForm(reply);
        const formKind = detected?.form ?? null;
        const formHint =
          formKind === "outbound_create"
            ? "Your Create Outbound Shipment form is below — same PrepCorex form, inside Lexi."
            : formKind === "outbound_guided"
              ? "I'll walk you through outbound step by step — pick products/SKUs with dropdowns, then Confirm."
              : formKind === "inbound_create"
                ? "Use the inbound form below — fill the fields, then Review & Confirm."
                : formKind === "report_generate"
                  ? "Choose the report type and period below."
                  : "";
        setMessages((prev) => [
          ...prev,
          {
            id: newId(),
            role: "assistant",
            content: stripFakeDownloadLinks(stripFormTag(reply)) || formHint,
            report: data.report ?? undefined,
          },
        ]);
        setPendingAction(data.pendingAction ?? null);
        if (formKind && !data.pendingAction) {
          if (formKind === "outbound_create") {
            layoutBeforeOutboundRef.current = layout;
            setLayoutMode("expanded");
          }
          if (formKind === "outbound_guided") {
            const hint = detected?.hint || "";
            setOutboundProductHint(hint);
            setOutboundIntent(
              hint
                ? { lines: [{ hint, quantity: 1, packOf: 1 }] }
                : null
            );
            setInboundIntent(null);
          }
          if (formKind === "inbound_create") {
            // Prefer the client's full message (multi-product), not only the short form hint.
            const lastUser = [...nextMessages]
              .reverse()
              .find((m) => m.role === "user")
              ?.content;
            const fromUser = lastUser ? parseInboundIntent(lastUser) : null;
            const hint = detected?.hint || "";
            const fromHint = hint
              ? parseInboundIntent(`create inbound for ${hint}`) || {
                  lines: [{ productName: hint, quantity: 1, productSubType: "new" as const }],
                  productName: hint,
                  productSubType: "new" as const,
                  quantity: 1,
                }
              : null;
            setInboundIntent(
              fromUser?.lines?.length
                ? fromUser
                : fromHint?.lines?.length
                  ? fromHint
                  : fromUser || fromHint
            );
            setOutboundIntent(null);
            setOutboundProductHint("");
          }
          setActiveForm(formKind);
        }
        scrollToBottom();
      } catch (error) {
        const text = error instanceof Error ? error.message : "LEXI request failed.";
        setMessages((prev) => [
          ...prev,
          { id: newId(), role: "assistant", content: `Sorry — ${text}` },
        ]);
      } finally {
        setLoading(false);
      }
    },
    [getToken, layout, scrollToBottom, setLayoutMode]
  );

  const openUiForm = useCallback(
    (form: LexiUiForm, userLabel: string, assistantHint: string) => {
      if (loading || executing) return;
      setPendingAction(null);
      setActiveForm(form);
      setMessages((prev) => [
        ...prev,
        { id: newId(), role: "user", content: userLabel, displayContent: userLabel },
        {
          id: newId(),
          role: "assistant",
          content: assistantHint,
        },
      ]);
      scrollToBottom();
    },
    [executing, loading, scrollToBottom]
  );

  const openReportForm = useCallback(() => {
    openUiForm(
      "report_generate",
      "Summary",
      "Use the form below — choose the report type and period, then Generate CSV."
    );
  }, [openUiForm]);

  const openInboundForm = useCallback(
    (sourceText?: string, displayLabel?: string) => {
      if (loading || executing) return;
      const intent = sourceText ? parseInboundIntent(sourceText) : null;
      setInboundIntent(intent);
      const label =
        displayLabel ||
        (intent?.lines?.length
          ? `Create inbound (${intent.lines.length} line${intent.lines.length > 1 ? "s" : ""})`
          : intent?.productName
            ? `Create inbound (${intent.productName}${intent.quantity != null ? ` × ${intent.quantity}` : ""})`
            : "Create inbound");
      openUiForm("inbound_create", label, summarizeInboundIntent(intent));
    },
    [executing, loading, openUiForm]
  );

  const closeOutboundForm = useCallback(() => {
    setActiveForm(null);
    setLayoutMode(layoutBeforeOutboundRef.current || "floating");
  }, [setLayoutMode]);

  const openOutboundForm = useCallback(() => {
    if (loading || executing) return;
    layoutBeforeOutboundRef.current = layout;
    setLayoutMode("expanded");
    openUiForm("outbound_create", "Create outbound", outboundBlankFormMessage("full"));
  }, [executing, layout, loading, openUiForm, setLayoutMode]);

  const openOutboundGuided = useCallback(
    (sourceText?: string, displayLabel?: string) => {
      if (loading || executing) return;
      const intent = sourceText ? parseOutboundIntent(sourceText) : null;
      const hint = intent?.lines?.[0]?.hint || "";
      setOutboundIntent(intent);
      setOutboundProductHint(hint);
      const label =
        displayLabel ||
        (intent?.lines?.length
          ? `Create outbound (${intent.lines.length} line${intent.lines.length > 1 ? "s" : ""})`
          : "Ship with Lexi");
      openUiForm("outbound_guided", label, summarizeOutboundIntent(intent));
    },
    [executing, loading, openUiForm]
  );

  const handleOutboundSuccess = useCallback(
    (ctx: { requestIds: string[]; totalRequestsCreated: number }) => {
      closeOutboundForm();
      const ids = ctx.requestIds.filter(Boolean);
      const idText = ids.length ? ` Request ID(s): ${ids.join(", ")}.` : "";
      setMessages((prev) => [
        ...prev,
        {
          id: newId(),
          role: "assistant",
          content: `Outbound submitted — ${ctx.totalRequestsCreated} shipment request(s) created.${idText} Stock is reserved until warehouse dispatch or cancel.`,
        },
      ]);
      scrollToBottom();
    },
    [closeOutboundForm, scrollToBottom]
  );

  const submitReportForm = useCallback(
    async (fields: { reportType: string; period?: string; from?: string; to?: string }) => {
      const token = await getToken();
      const res = await fetch("/api/client/lexi/report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(fields),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not generate that report.");

      setActiveForm(null);
      setMessages((prev) => [
        ...prev,
        {
          id: newId(),
          role: "assistant",
          content: stripFakeDownloadLinks(String(data.reply ?? "CSV ready.")),
          report: data.report ?? undefined,
        },
      ]);
      scrollToBottom();
    },
    [getToken, scrollToBottom]
  );

  const submitCreateForm = useCallback(
    async (kind: "inbound_create" | "outbound_create", fields: Record<string, unknown>) => {
      const token = await getToken();
      const res = await fetch("/api/client/lexi/propose", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ kind, fields }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not prepare that request.");

      setActiveForm(null);
      setOutboundProductHint("");
      setOutboundIntent(null);
      setInboundIntent(null);
      if (kind === "outbound_create") {
        setLayoutMode(layoutBeforeOutboundRef.current || "floating");
      }
      setPendingAction(data.pendingAction ?? null);
      setMessages((prev) => [
        ...prev,
        {
          id: newId(),
          role: "assistant",
          content: String(
            data.reply ??
              (kind === "outbound_create"
                ? "Outbound ready — Confirm below to create the pending shipment."
                : "Inbound ready — Confirm below to create the pending request.")
          ),
        },
      ]);
      scrollToBottom();
    },
    [getToken, scrollToBottom, setLayoutMode]
  );

  const sendUserText = useCallback(
    async (text: string, displayText?: string) => {
      const trimmed = text.trim();
      if (!trimmed || loading) return;

      const lower = trimmed.toLowerCase();
      const wantsReportForm =
        (/\b(generate|export|download)\b/.test(lower) && /\b(report|csv)\b/.test(lower) && /\bform\b/.test(lower)) ||
        (/\breport\b/.test(lower) && /\bform\b/.test(lower)) ||
        lower === "summary" ||
        lower === "generate report";
      const clearlyInbound = isClearlyInboundRequest(trimmed);
      const parsedInbound = clearlyInbound ? parseInboundIntent(trimmed) : null;

      // Inbound first — never let "create … product" steal inbound into outbound.
      const inboundHasDetails = Boolean(
        parsedInbound?.lines?.length ||
          parsedInbound?.productName ||
          parsedInbound?.quantity
      );
      const wantsInboundFullForm =
        !inboundHasDetails &&
        (lower === "create inbound" ||
          lower === "open the inbound create form." ||
          /\binbound\s+form\b/.test(lower) ||
          (/\b(open|show|full)\b/.test(lower) && /\binbound\b/.test(lower)) ||
          // Simple wording with no product details yet
          (/\b(create|new|start|make|add|want|need|help)\b/.test(lower) &&
            /\b(inbound|receive|receiving|restock)\b/.test(lower) &&
            !/\b(report|csv|pending|status|cancel|evidence|product|sku|qty|unit|units)\b/.test(
              lower
            )));
      const wantsInboundGuided =
        clearlyInbound &&
        (inboundHasDetails ||
          (/\b(create|new|start|make|add|submit|want|need)\b/.test(lower) &&
            /\b(inbound|inventory|restock|receive)\b/.test(lower) &&
            !/\b(report|csv|pending|status|cancel|evidence)\b/.test(lower)));

      // 1) Create outbound / full form → classic PrepCorex outbound form
      const wantsOutboundFullForm =
        !clearlyInbound &&
        (lower === "create outbound" ||
          lower === "open the outbound create form." ||
          /\boutbound\s+form\b/.test(lower) ||
          /\b(open|show|full)\b.*\boutbound\b/.test(lower) ||
          (/\b(create|open|show)\b/.test(lower) &&
            /\bfull\b/.test(lower) &&
            /\boutbound\b/.test(lower)) ||
          // Simple wording with no product details — still open a form and explain what's needed
          (/\b(create|new|start|make|want|need|help)\b/.test(lower) &&
            /\b(outbound|oubound|outbund|shipment)\b/.test(lower) &&
            !/\b(for|sku|product|unit|units|qty|fba|spd|ltl|form)\b/.test(lower)));
      // 2) Ship with Lexi / rough details → guided flow (prefills + asks only what’s missing)
      const parsedOutbound = clearlyInbound ? null : parseOutboundIntent(trimmed);
      const wantsOutboundGuided =
        !clearlyInbound &&
        (Boolean(parsedOutbound?.lines?.length) ||
          Boolean(parsedOutbound?.service || parsedOutbound?.shipmentPreference) ||
          lower === "ship with lexi" ||
          lower === "help me create an outbound step by step." ||
          /\bship with lexi\b/.test(lower) ||
          (/\b(help me|for me|step by step|walk me|ask me|guided)\b/.test(lower) &&
            /\b(outbound|oubound|ship)\b/.test(lower)) ||
          (/\b(oubound|outbund|outboud|out[\s\-]?bound)\b/.test(lower) &&
            /\b(for|sku|product|unit|qty|fba|spd|ltl)\b/.test(lower)) ||
          /\b(create|ship|send)\b.*\b(oubound|outbund|outbound)\b.*\b(for|sku|product|unit)\b/.test(
            lower
          ) ||
          (/\b(create|ship)\b.*\b(sku|product)\b/.test(lower) &&
            !/\binbound\b/.test(lower)) ||
          (/\bi\s+(want|need)\s+to\s+ship\b/.test(lower) && !/\binbound\b/.test(lower)) ||
          /\bship\s+[a-z0-9]/i.test(lower));

      if (wantsInboundFullForm) {
        openInboundForm(undefined, displayText || undefined);
        return;
      }
      if (wantsInboundGuided) {
        openInboundForm(trimmed, displayText || undefined);
        return;
      }

      // Exact "Create outbound" chip → full form. Rough "create outbound for X…" → guided.
      if (wantsOutboundFullForm && !parsedOutbound?.lines?.length) {
        openOutboundForm();
        return;
      }
      if (wantsOutboundGuided) {
        openOutboundGuided(trimmed, displayText || undefined);
        return;
      }
      if (wantsOutboundFullForm) {
        openOutboundForm();
        return;
      }
      if (wantsReportForm) {
        openReportForm();
        return;
      }

      setPendingAction(null);
      setActiveForm(null);
      const shown = String(displayText || "").trim();
      const userMsg: UiMessage = {
        id: newId(),
        role: "user",
        content: trimmed,
        ...(shown && shown !== trimmed ? { displayContent: shown } : {}),
      };
      const next = [...messages, userMsg];
      setMessages(next);
      scrollToBottom();
      await sendToLexi(next);
    },
    [
      loading,
      messages,
      openInboundForm,
      openOutboundForm,
      openOutboundGuided,
      openReportForm,
      scrollToBottom,
      sendToLexi,
    ]
  );

  const handleSend = async () => {
    const text = input.trim();
    if (!text || loading) return;
    stopVoice();
    setVoiceInterim("");
    setInput("");
    await sendUserText(text);
  };

  const handleConfirm = async () => {
    if (!pendingAction || executing) return;
    setExecuting(true);
    try {
      let resultMessage = "";
      const isBrowser = LEXI_ENDUSER_BROWSER_ACTION_TYPES.includes(pendingAction.type);

      if (isBrowser) {
        const user = auth.currentUser;
        if (!user) throw new Error("Not signed in.");
        // Force payload uid to signed-in user before browser execute.
        const payload = {
          ...(pendingAction.payload as Record<string, unknown>),
          clientUserId: user.uid,
        };
        resultMessage = await lexiRunClientAction(
          { ...pendingAction, payload: payload as LexiPendingAction["payload"] },
          user.uid,
          user.displayName || userProfile?.name || "Client"
        );
      } else {
        const token = await getToken();
        const res = await fetch("/api/client/lexi/execute", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: {
              ...pendingAction,
              payload: {
                ...(pendingAction.payload as object),
                clientUserId: userProfile?.uid,
              },
            },
          }),
        });
        const data = await res.json();
        if (data.delegateToClient) {
          const user = auth.currentUser;
          if (!user) throw new Error("Not signed in.");
          resultMessage = await lexiRunClientAction(
            data.action as LexiPendingAction,
            user.uid,
            user.displayName || userProfile?.name || "Client"
          );
        } else {
          if (!res.ok) throw new Error(data.error || "Action failed.");
          resultMessage = String(data.message ?? "Action completed.");
        }
      }

      const systemNote: UiMessage = {
        id: newId(),
        role: "user",
        content: `[Confirmed ${pendingAction.type}]\n${pendingAction.summary}\nResult: ${resultMessage}`,
      };
      const next = [...messages, systemNote];
      setMessages(next);
      setPendingAction(null);
      scrollToBottom();
      await sendToLexi(next);
    } catch (error) {
      const text = error instanceof Error ? error.message : "Action failed.";
      setMessages((prev) => [
        ...prev,
        { id: newId(), role: "assistant", content: `Action failed: ${text}` },
      ]);
    } finally {
      setExecuting(false);
    }
  };

  if (!enabled) return null;

  const panelClass = cn(
    "z-[60] flex flex-col overflow-hidden border border-slate-200/80 bg-[#f7f8fa] shadow-2xl dark:border-slate-700 dark:bg-slate-950",
    layout === "floating" &&
      "fixed bottom-24 right-4 h-[min(560px,calc(100vh-7.5rem))] w-[min(420px,calc(100vw-2rem))] rounded-2xl sm:bottom-28 sm:right-6",
    layout === "drawer" &&
      "fixed inset-y-0 right-0 h-full w-[min(440px,100vw)] rounded-none border-l shadow-[-12px_0_40px_rgba(15,23,42,0.12)]",
    layout === "expanded" &&
      activeForm === "outbound_create" &&
      "fixed inset-2 sm:inset-4 h-auto max-h-[calc(100vh-1rem)] w-auto max-w-6xl rounded-2xl sm:left-1/2 sm:right-auto sm:w-full sm:-translate-x-1/2",
    layout === "expanded" &&
      activeForm !== "outbound_create" &&
      "fixed inset-3 sm:inset-6 h-auto max-h-[calc(100vh-1.5rem)] w-auto max-w-3xl rounded-2xl sm:left-1/2 sm:right-auto sm:w-full sm:-translate-x-1/2"
  );

  const showSuggestions = messages.length <= 2 && !pendingAction && !loading && !activeForm;

  return (
    <>
      {!open ? (
        <Button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed bottom-24 right-4 z-[60] h-14 w-14 rounded-full bg-gradient-to-br from-violet-600 to-indigo-700 p-0 shadow-lg shadow-violet-600/30 hover:from-violet-500 hover:to-indigo-600 sm:bottom-28 sm:right-6"
          aria-label="Open LEXI"
          title="LEXI™ · Powered by PrepCorex"
        >
          <Sparkles className="h-6 w-6 text-white" />
        </Button>
      ) : null}

      {open ? (
        <>
          {layout === "expanded" ? (
            <button
              type="button"
              aria-label="Close Lexi backdrop"
              className="fixed inset-0 z-[55] bg-slate-900/30 backdrop-blur-[2px]"
              onClick={() => setOpen(false)}
            />
          ) : null}

          <div className={panelClass}>
            <div className="flex items-center justify-between gap-2 border-b border-violet-500/20 bg-gradient-to-r from-violet-700 via-violet-600 to-indigo-700 px-4 py-3 text-white">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-white/25">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="font-semibold leading-tight tracking-tight">
                    LEXI<sup className="ml-0.5 text-[9px] font-normal opacity-90">™</sup>
                  </p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-violet-100">
                    <span
                      className={cn(
                        "inline-block h-1.5 w-1.5 rounded-full",
                        loading || executing ? "animate-pulse bg-amber-300" : "bg-emerald-300"
                      )}
                    />
                    <span className="truncate">{statusLabel}</span>
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title="Floating"
                  className={cn("h-8 w-8 text-white hover:bg-white/15", layout === "floating" && "bg-white/20")}
                  onClick={() => setLayoutMode("floating")}
                >
                  <Minimize2 className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title="Side drawer"
                  className={cn("h-8 w-8 text-white hover:bg-white/15", layout === "drawer" && "bg-white/20")}
                  onClick={() => setLayoutMode("drawer")}
                >
                  <PanelRight className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title="Expanded"
                  className={cn("h-8 w-8 text-white hover:bg-white/15", layout === "expanded" && "bg-white/20")}
                  onClick={() => setLayoutMode("expanded")}
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-white hover:bg-white/15"
                  onClick={() => setOpen(false)}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>

            <div
              ref={scrollRef}
              className="min-h-0 flex-1 space-y-3 overflow-y-scroll overscroll-contain px-4 py-4 [scrollbar-gutter:stable] [scrollbar-width:thin] [scrollbar-color:rgb(139_92_246)_rgb(226_232_240)] [&::-webkit-scrollbar]:w-2.5 [&::-webkit-scrollbar-track]:rounded-full [&::-webkit-scrollbar-track]:bg-slate-200/80 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-violet-500/80 hover:[&::-webkit-scrollbar-thumb]:bg-violet-600"
            >
              {messages.map((m) => {
                const isUser = m.role === "user";
                const isConfirmMeta = isUser && m.content.startsWith("[Confirmed ");
                return (
                  <div
                    key={m.id}
                    className={cn("max-w-[92%] text-sm", isUser ? "ml-auto" : "mr-auto")}
                  >
                    {isConfirmMeta ? (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50/90 px-3 py-2 text-[12px] text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-50">
                        <div className="mb-1 flex items-center gap-1.5 font-medium">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Confirmed
                        </div>
                        <LexiMarkdown content={m.content.replace(/^\[Confirmed [^\]]+\]\n?/, "")} />
                      </div>
                    ) : isUser ? (
                      <div className="rounded-2xl rounded-br-md bg-violet-600 px-3.5 py-2.5 text-white shadow-sm">
                        <p className="whitespace-pre-wrap text-[13px] leading-relaxed">
                          {m.displayContent ?? m.content}
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-2xl rounded-bl-md border border-slate-200/80 bg-white px-3.5 py-2.5 text-slate-800 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
                        {m.content ? <LexiMarkdown content={m.content} /> : null}
                        {m.report ? (
                          <button
                            type="button"
                            onClick={() => downloadReportCsv(m.report!)}
                            className="mt-2.5 flex w-full items-center gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-left text-xs font-medium text-violet-900 transition hover:bg-violet-100 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-100"
                          >
                            <Download className="h-3.5 w-3.5 shrink-0" />
                            <span className="min-w-0 flex-1 truncate">
                              Download CSV — {m.report.title}
                            </span>
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>
                );
              })}

              {loading ? (
                <div className="mr-auto flex max-w-[85%] items-center gap-2 rounded-2xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-sm text-muted-foreground shadow-sm dark:border-slate-700 dark:bg-slate-900">
                  <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
                  Lexi is working…
                </div>
              ) : null}

              {showSuggestions ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      disabled={loading}
                      onClick={() => {
                        if (s.form === "report_generate") openReportForm();
                        else if (s.form === "outbound_create") openOutboundForm();
                        else if (s.form === "outbound_guided") openOutboundGuided(s.prompt, s.label);
                        else if (s.form === "inbound_create") openInboundForm(undefined, s.label);
                        else void sendUserText(s.prompt, s.label);
                      }}
                      className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 shadow-sm transition hover:border-violet-300 hover:bg-violet-50 hover:text-violet-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              ) : null}

              {activeForm === "outbound_guided" && !pendingAction && userProfile?.uid ? (
                <div className="pt-1">
                  <LexiOutboundGuidedWizard
                    key={JSON.stringify(outboundIntent || outboundProductHint || "guided")}
                    userId={userProfile.uid}
                    disabled={loading || executing}
                    initialProductHint={outboundProductHint}
                    initialIntent={outboundIntent}
                    onCancel={() => {
                      setActiveForm(null);
                      setOutboundProductHint("");
                      setOutboundIntent(null);
                    }}
                    onSubmit={(fields) => submitCreateForm("outbound_create", fields)}
                  />
                </div>
              ) : null}

              {activeForm === "outbound_create" && !pendingAction ? (
                <div className="pt-1">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-[12px] font-medium text-slate-600 dark:text-slate-300">
                      Create Outbound Shipment
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px]"
                      onClick={closeOutboundForm}
                    >
                      Close form
                    </Button>
                  </div>
                  {inventoryLoading ? (
                    <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-4 text-sm text-muted-foreground dark:border-slate-700 dark:bg-slate-900">
                      <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
                      Loading your inventory…
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-violet-200 bg-white p-3 shadow-sm dark:border-violet-900 dark:bg-slate-900">
                      <CreateShipmentWithLabelsForm
                        inventory={outboundInventory}
                        onSuccess={handleOutboundSuccess}
                      />
                    </div>
                  )}
                </div>
              ) : null}

              {activeForm === "inbound_create" && !pendingAction && userProfile?.uid ? (
                <div className="pt-1">
                  <LexiInboundCreateForm
                    userId={userProfile.uid}
                    disabled={loading || executing}
                    initialIntent={inboundIntent}
                    onCancel={() => {
                      setActiveForm(null);
                      setInboundIntent(null);
                    }}
                    onSubmit={(fields) => submitCreateForm("inbound_create", fields)}
                  />
                </div>
              ) : null}

              {activeForm === "report_generate" && !pendingAction ? (
                <div className="pt-1">
                  <LexiReportGenerateForm
                    disabled={loading || executing}
                    onCancel={() => setActiveForm(null)}
                    onSubmit={submitReportForm}
                  />
                </div>
              ) : null}
            </div>

            {pendingAction ? (
              <div className="shrink-0 border-t border-amber-200/80 bg-gradient-to-b from-amber-50 to-orange-50/80 px-4 py-3 dark:border-amber-900 dark:from-amber-950/50 dark:to-amber-950/20">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-800/80 dark:text-amber-200/80">
                  Confirm required
                </p>
                <p className="mt-1 text-sm font-medium leading-snug text-amber-950 dark:text-amber-50">
                  {pendingAction.summary}
                </p>
                <p className="mt-1 text-[11px] text-amber-800/70 dark:text-amber-200/70">
                  Nothing changes until you confirm.
                </p>
                <div className="mt-2.5 flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="bg-violet-600 hover:bg-violet-700"
                    disabled={executing}
                    onClick={() => void handleConfirm()}
                  >
                    {executing ? (
                      <>
                        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                        Running…
                      </>
                    ) : (
                      "Confirm"
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="border-amber-300 bg-white/80"
                    disabled={executing}
                    onClick={() => setPendingAction(null)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="shrink-0 border-t border-slate-200/80 bg-white/90 p-3 backdrop-blur dark:border-slate-800 dark:bg-slate-950/90">
              <div className="flex gap-2">
                <Textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={
                    voiceListening
                      ? "Listening… speak now"
                      : "Ask Lexi about your inventory or requests…"
                  }
                  rows={2}
                  className="min-h-[48px] resize-none rounded-xl border-slate-200 bg-white shadow-sm dark:border-slate-700"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                />
                {voiceSupported ? (
                  <Button
                    type="button"
                    size="icon"
                    variant={voiceListening ? "destructive" : "outline"}
                    className="h-12 w-12 shrink-0 rounded-xl"
                    title={voiceListening ? "Stop voice input" : "Start voice input"}
                    disabled={loading || executing}
                    onClick={() => toggleVoice()}
                  >
                    {voiceListening ? (
                      <MicOff className="h-4 w-4" />
                    ) : (
                      <Mic className="h-4 w-4" />
                    )}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="icon"
                  className="h-12 w-12 shrink-0 rounded-xl bg-violet-600 hover:bg-violet-700"
                  disabled={loading || !input.trim()}
                  onClick={() => void handleSend()}
                >
                  <Send className="h-4 w-4" />
                </Button>
              </div>
              {voiceListening && voiceInterim ? (
                <p className="mt-1 truncate text-[11px] text-violet-700 dark:text-violet-300">
                  {voiceInterim}
                </p>
              ) : null}
              {voiceError ? (
                <p className="mt-1 text-[11px] text-destructive">{voiceError}</p>
              ) : null}
              <div className="mt-2 space-y-0.5 text-center text-[10px] leading-snug text-muted-foreground">
                <p>LEXI™ · Your account only · Confirm before changes</p>
                <p>LEXI can be wrong — please review details before you Confirm.</p>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
