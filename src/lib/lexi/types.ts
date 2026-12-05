export type LexiActionType =
  | "inbound_create"
  | "inbound_update"
  | "inbound_approve"
  | "inbound_reject"
  | "inbound_complete"
  | "inbound_cancel"
  | "outbound_create"
  | "outbound_approve"
  | "outbound_reject"
  | "outbound_cancel"
  | "outbound_pick_pack"
  | "outbound_ship_inventory"
  | "outbound_dispatch"
  | "outbound_invoice"
  | "inbound_fulfill_all"
  | "outbound_fulfill_all"
  | "restock"
  | "return_review"
  | "dispose_review"
  | "delete_review"
  | "quarantine_review"
  | "label_review";

/** Admin Lexi actions that run in the admin browser after Confirm. */
export const LEXI_CLIENT_ACTION_TYPES: LexiActionType[] = [
  "inbound_complete",
  "inbound_fulfill_all",
  "inbound_update",
  "inbound_cancel",
  "outbound_fulfill_all",
  "outbound_create",
  "outbound_reject",
  "outbound_cancel",
  "outbound_pick_pack",
  "outbound_ship_inventory",
  "outbound_dispatch",
  "outbound_invoice",
  "restock",
  "return_review",
  "dispose_review",
  "delete_review",
  "quarantine_review",
  "label_review",
];

/** Client Lexi actions that run on the server after Confirm. */
export const LEXI_ENDUSER_SERVER_ACTION_TYPES: LexiActionType[] = ["inbound_create"];

/** Client Lexi actions that run in the client browser after Confirm. */
export const LEXI_ENDUSER_BROWSER_ACTION_TYPES: LexiActionType[] = [
  "inbound_update",
  "inbound_cancel",
  "outbound_create",
  "outbound_cancel",
];

export type LexiReportAttachment = {
  title: string;
  filename: string;
  csv: string;
};

export type LexiPendingQueueItem = {
  key: string;
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  type: string;
  productName: string;
  quantity: number;
  proposeTool: string;
  supported: boolean;
  skipReason?: string;
  labelKind?: "refund" | "topup" | "api_fee";
  batchId?: string;
  batchLineId?: string;
};

export type LexiPendingProcessingQueue = {
  mode: "approve" | "fulfill";
  total: number;
  supportedCount: number;
  skippedCount: number;
  items: LexiPendingQueueItem[];
  currentIndex: number;
};

export type LexiChatMessage = {
  role: "user" | "assistant" | "system";
  content: string;
};

export type LexiPendingAction = {
  id: string;
  type: LexiActionType;
  summary: string;
  payload: LexiActionPayload;
};

export type LexiActionPayload =
  | LexiInboundCreatePayload
  | LexiInboundUpdatePayload
  | LexiInboundApprovePayload
  | LexiInboundCompletePayload
  | LexiOutboundCreatePayload
  | LexiOutboundApprovePayload
  | LexiOutboundJobPayload
  | LexiRejectPayload
  | LexiCancelPayload
  | LexiOutboundDispatchPayload
  | LexiOutboundInvoicePayload
  | LexiRestockPayload
  | LexiReviewPayload
  | LexiDisposeReviewPayload
  | LexiLabelReviewPayload;

export type LexiInboundCreateLine = {
  productName: string;
  /** Optional — client can add later from Inventory if omitted. */
  sku?: string;
  quantity: number;
  productSubType: "new" | "restock";
  /** Required for restock — inventory product id from find_products. */
  productId?: string;
  retailIdentifier?: string;
  expiryDate?: string;
  unitLengthIn?: number;
  unitWidthIn?: number;
  unitHeightIn?: number;
  unitWeightLb?: number;
};

export type LexiInboundCreatePayload = {
  clientUserId: string;
  clientUserName: string;
  /**
   * Multi-product create (one pending inventoryRequest per line).
   * When set, top-level productName/quantity are ignored for creation.
   */
  lines?: LexiInboundCreateLine[];
  /** Single-product fields (legacy / one-line form). */
  productName?: string;
  sku?: string;
  quantity?: number;
  productSubType?: "new" | "restock";
  productId?: string;
  remarks?: string;
  retailIdentifier?: string;
  expiryDate?: string;
  /** Optional inbound shipment tracking (shared across lines). */
  trackingNumber?: string;
  carrier?: string;
  unitLengthIn?: number;
  unitWidthIn?: number;
  unitHeightIn?: number;
  unitWeightLb?: number;
};

/**
 * Partial update for a pending inbound (Inventory → Update Request).
 * Only include fields the user wants to change. Pass empty string for
 * sku / retailIdentifier / remarks / expiryDate to clear them.
 */
export type LexiInboundUpdatePayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  /** Display name for Confirm summary (current or new). */
  productName: string;
  /** New product name when renaming. */
  productNameNew?: string;
  sku?: string;
  quantity?: number;
  retailIdentifier?: string;
  expiryDate?: string;
  remarks?: string;
  unitLengthIn?: number | null;
  unitWidthIn?: number | null;
  unitHeightIn?: number | null;
  unitWeightLb?: number | null;
};

export type LexiInboundApprovePayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  quantity: number;
};

export type LexiInboundCompletePayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  sku: string;
  quantity?: number;
  warehouseId?: string;
  binPath?: string;
  useDefaultBin?: boolean;
};

export type LexiOutboundLinePayload = {
  productId: string;
  productName: string;
  sku?: string;
  quantity: number;
  packOf: number;
  unitPrice: number;
  totalPrice: number;
};

export type LexiOutboundCreatePayload = {
  clientUserId: string;
  clientUserName: string;
  service: string;
  shipmentPreference: "box" | "pallet";
  productType?: string;
  /** YYYY-MM-DD requested shipping date. */
  shippingDate?: string;
  customDimensions?: string;
  shipTo?: string;
  remarks?: string;
  bubbleWrapFeet?: number;
  stickerRemovalItems?: number;
  warningLabels?: number;
  /** Optional shipping label URL(s), comma-separated when multiple. */
  labelUrl?: string;
  lines: LexiOutboundLinePayload[];
  fbaLabelWorkflow: boolean;
};

export type LexiInboundFulfillAllPayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  sku: string;
  quantity: number;
  skipApprove?: boolean;
  useDefaultBin?: boolean;
  binPath?: string;
  warehouseId?: string;
};

export type LexiOutboundFulfillAllPayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  quantity: number;
  trackingNumber?: string;
  useShipFromInventory?: boolean;
  skipApprove?: boolean;
};

export type LexiOutboundApprovePayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  quantity: number;
};

export type LexiRejectPayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  reason: string;
};

/** Cancel a pending inbound or outbound request (with reason). */
export type LexiCancelPayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  reason: string;
};

/**
 * Create PrepCorex invoice (On clients) or append CRM draft (Off clients)
 * for a shipment request / shipped rows.
 */
export type LexiOutboundInvoicePayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  /** Optional explicit shipped doc ids; otherwise resolve from requestId. */
  shippedIds?: string[];
};

export type LexiOutboundJobPayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
};

export type LexiOutboundDispatchPayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  trackingNumber?: string;
};

export type LexiRestockPayload = {
  clientUserId: string;
  clientUserName: string;
  productId: string;
  productName: string;
  quantity: number;
  remarks?: string;
};

export type LexiReviewPayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  productName: string;
  decision: "approve" | "reject";
  reason?: string;
};

export type LexiDisposeReviewPayload = LexiReviewPayload & {
  batchId?: string;
  batchLineId?: string;
  productId?: string;
  quantity?: number;
};

export type LexiLabelReviewPayload = {
  clientUserId: string;
  clientUserName: string;
  requestId: string;
  kind: "refund" | "topup" | "api_fee";
  decision: "approve" | "reject";
  reason?: string;
};

export type LexiExecuteResult = {
  ok: boolean;
  message: string;
  data?: Record<string, unknown>;
};
