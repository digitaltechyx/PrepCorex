import type { User as FirebaseUser } from "firebase/auth";
import type { PlatformDocument } from "@/lib/platform-documents-types";

export type UserRole = "admin" | "user" | "commission_agent" | "sub_admin" | "warehouse_operator";
export type UserStatus = "pending" | "approved" | "deleted" | "locked" | "disabled";

/** Location that can be assigned to users and to sub admins for scoping. */
export interface Location {
  id: string;
  name: string;
  country?: string;
  stateOrProvince?: string;
  street1?: string;
  street2?: string;
  city?: string;
  zip?: string;
  active: boolean;
  /** When true, auto-assigned to new/existing clients as the inbound warehouse. */
  isDefaultInbound?: boolean;
  /** White-label owner. Missing / prepcorex = PrepCorex master warehouses. */
  organizationId?: string | null;
  createdAt?: Date;
}

/** Physical warehouse root for barcode / bin hierarchy (see docs/BARCODE_SCANNING/01_LOCATION_STRUCTURE.md). */
export interface WarehouseDoc {
  id: string;
  /** Short code used in bin paths, e.g. NJ02 */
  code: string;
  name: string;
  active: boolean;
  /** Optional link to `locations/{id}` for user assignment and legacy flows. */
  linkedLocationId?: string | null;
  /** White-label owner. Missing / prepcorex = PrepCorex master warehouses. */
  organizationId?: string | null;
  country?: string;
  stateOrProvince?: string;
  street1?: string;
  street2?: string;
  city?: string;
  zip?: string;
  /** Admin-defined purpose labels reused when configuring areas in this warehouse. */
  customPurposes?: string[];
  createdAt?: { seconds: number; nanoseconds: number } | Date;
  updatedAt?: { seconds: number; nanoseconds: number } | Date;
}

/** Operational zone type - see `docs/BARCODE_SCANNING/03_WAREHOUSE_WORKFLOW_V2.md` Part 0. */
export type WarehouseAreaType =
  | "storage"
  | "receiving"
  | "quarantine"
  | "damaged"
  | "returns"
  | "packing"
  | "dispatch";

/** Zone metadata under a warehouse. Shelving (bins) is optional for any area. */
export interface WarehouseAreaDoc {
  id: string;
  /** Single segment used in bin path, e.g. A */
  code: string;
  name?: string;
  /** What happens here (multi-select). Admin can add custom labels. */
  purposes?: string[];
  /** @deprecated Legacy single type — use `purposes`. Kept for older Firestore docs. */
  areaType?: WarehouseAreaType | string;
  active: boolean;
  createdAt?: { seconds: number; nanoseconds: number } | Date;
  updatedAt?: { seconds: number; nanoseconds: number } | Date;
}

/** Leaf storage slot: Warehouse → Area → Row → Bay → Level → binCode */
export interface WarehouseBinDoc {
  id: string;
  area: string;
  row: string;
  bay: string;
  level: string;
  binCode: string;
  /** Full human-readable address, e.g. NJ02-A-1-A-1-A1 */
  path: string;
  /** Encoded on printed labels (defaults to path; may become short id later). */
  barcode: string;
  active: boolean;
  /** Parent area doc id (set when bins are created from the layout wizard). */
  storageAreaId?: string;
  /** Marks bins from a one-off / temporary shelf block (admin can deactivate later). */
  temporary?: boolean;
  /** Groups bins added in one “add shelving” run (for filtered label print). */
  layoutBlockId?: string;
  createdAt?: { seconds: number; nanoseconds: number } | Date;
  updatedAt?: { seconds: number; nanoseconds: number } | Date;
}

/** Carton stock state — see `docs/BARCODE_SCANNING/03_WAREHOUSE_WORKFLOW_V2.md` Part 7. */
export type WarehouseCartonStatus =
  | "receiving"
  | "available"
  | "quarantine"
  | "damaged"
  | "expired"
  | "on_hold"
  | "reserved"
  /** Receive-first model: carton has been received at dock, awaiting putaway/allocation. */
  | "received"
  /** All lines have been put away into bins. */
  | "stowed"
  /** Some lines stowed, some still in receiving staging. */
  | "stowed_partial"
  /** Mixed carton has been split — its lines now live in different bins. The carton record is closed. */
  | "split"
  /** Carton is fully consumed (lines picked) or terminally closed. */
  | "closed"
  /** Receive was reversed — not on hand, not putaway-eligible. */
  | "voided";

export type WarehousePalletStatus = "receiving" | "available" | "on_hold" | "dispatched";

/** How stock entered the warehouse (receiving module). */
export type WarehouseReceiveMode = "crossdock" | "unpackaged";

/** Set at putaway: forward, hold closed in an area, or stow into bins. */
export type WarehousePutawayDisposition =
  | "forward"
  | "keep_closed"
  | "open_for_storage"
  /** Unallocated return — stage in pack area, then pack → dispatch. */
  | "return";

/** Cross-dock / return units on the outbound path. */
export type CrossdockDispatchStatus = "awaiting_pack" | "ready" | "dispatched";

/**
 * One SKU line inside a received carton. Single-SKU cartons have exactly one line.
 * Mixed cartons have N lines. Damaged units are recorded as their own line with
 * `condition = "damaged"` so they can be routed to quarantine independently.
 */
export interface WarehouseCartonLine {
  /** Stable id inside the carton (used by Putaway / Allocate). */
  lineId: string;
  sku: string;
  productTitle?: string | null;
  quantity: number;
  lot?: string | null;
  expiry?: string | null;
  /** "good" lines flow to normal SKU bins; "damaged" goes to quarantine. */
  condition: "good" | "damaged";
  /** Set once this line has been put away. null = still in receiving staging. */
  binId?: string | null;
  /** Floor area code when `binId` is null (line-level; falls back to carton `stagingArea`). */
  stagingArea?: string | null;
  /** Allocation state for this specific line. */
  allocationStatus?: "unallocated" | "allocated" | "picked";
  /** When admin allocates this line to a client/request. */
  clientId?: string | null;
  inventoryRequestId?: string | null;
  /** Linked client product return (RMA) when received as a return. */
  productReturnId?: string | null;
  /** When this damaged line entered quarantine (putaway). */
  quarantineAt?: { seconds: number; nanoseconds: number } | Date | string | null;
  /** Set when quarantine stock was disposed (manual). */
  quarantineDisposedAt?: { seconds: number; nanoseconds: number } | Date | string | null;
  /** Set when operator released quarantine stock back to good storage. */
  quarantineReleasedAt?: { seconds: number; nanoseconds: number } | Date | string | null;
}

/** Physical carton (WHAT) — `warehouses/{id}/cartons/{cartonId}`. */
export interface WarehouseCartonDoc {
  id: string;
  /** Human + QR id, e.g. CTN-2026-00042 */
  cartonCode: string;
  /**
   * Single-SKU root field (kept for backward compat + label rendering).
   * For mixed cartons, this is the string "MIXED" and `lines` is the source of truth.
   */
  sku: string;
  lot?: string | null;
  /** ISO date YYYY-MM-DD when expiry-managed */
  expiry?: string | null;
  /** Total good+damaged units across all lines. */
  quantity: number;
  status: WarehouseCartonStatus;
  /** PrepCorex client (3PL) when stock is client-owned */
  clientId?: string | null;
  /** Display name when client was typed at receive (no system user). */
  receivedForClient?: string | null;
  /** Current bin doc id under this warehouse */
  binId?: string | null;
  /** Optional pallet grouping */
  palletId?: string | null;
  productTitle?: string | null;
  /** Client inventory request doc id when received against an inbound request. */
  inventoryRequestId?: string | null;
  /**
   * Client inbound name/ID (e.g. KS-BOX-7758) for matching shipped orders to inbound.
   */
  inboundProductName?: string | null;
  /** Client product return doc id when received as RMA */
  productReturnId?: string | null;
  /** Encoded on printed label QR */
  barcode: string;
  /**
   * Multi-SKU support. Always populated for new cartons (length 1 for single-SKU,
   * length N for mixed). Old single-SKU cartons may be missing this — readers should
   * fall back to root `sku`/`quantity`.
   */
  lines?: WarehouseCartonLine[];
  /** True when `lines.length > 1` (more than one distinct SKU). */
  isMixed?: boolean;
  /** True when received via open receiving (SKUs entered at dock). */
  isLoose?: boolean;
  /** True when this is a cross-dock polybag/small pack (PKG code, not CTN). */
  isPackage?: boolean;
  /** True when this is a shipping container (CTR code) — contents counted as cartons/pallets/packages. */
  isContainer?: boolean;
  /** Declared carton count inside the container (dock count, before SKU open-receive). */
  containerCartonCount?: number | null;
  /** Declared pallet count inside the container. */
  containerPalletCount?: number | null;
  /** Declared package/polybag count inside the container. */
  containerPackageCount?: number | null;
  /** crossdock = closed carton/pallet; unpackaged = units without master carton. */
  receiveMode?: WarehouseReceiveMode | null;
  /** True when received closed — no SKU manifest until putaway opens it. */
  isClosedCrossdock?: boolean;
  /**
   * True when this unit entered via Returns (walk-in / RMA), not inbound receive.
   * Closed return units reuse the closed-shell open-at-putaway UX but credit as returns.
   */
  isReturnReceive?: boolean;
  /** Chosen at putaway (forward / stage closed / open into bins). */
  putawayDisposition?: WarehousePutawayDisposition | null;
  /** Direct dispatch queue after forward putaway or hold linked to client outbound. */
  crossdockDispatchStatus?: CrossdockDispatchStatus | null;
  crossdockReadyToDispatchAt?: { seconds: number; nanoseconds: number } | Date;
  crossdockDispatchedAt?: { seconds: number; nanoseconds: number } | Date;
  /** Outbound courier label scanned at cross-dock dispatch. */
  crossdockCourierTracking?: string | null;
  /** Path B — client outbound linked to a held cross-dock unit. */
  crossdockLinkedShipmentRequestId?: string | null;
  /** Carrier tracking number on the inbound box (for admin reconciliation later). */
  trackingNumber?: string | null;
  /** UPS / FedEx / USPS / DHL / Other */
  carrier?: string | null;
  /** Free-text notes captured at the dock. */
  notes?: string | null;
  /** Uploaded photo of damage / packaging issue. */
  photoUrl?: string | null;
  /** Multiple dock photos (damage, packaging, etc.). */
  photoUrls?: string[];
  /** UID of operator who clicked Receive. */
  receivedBy?: string | null;
  /** Receiving staging area code (e.g. RCV-STAGE-A). */
  stagingArea?: string | null;
  /** Closed walk-in / cross-dock receive lot printed on the label. */
  receiveLot?: string | null;
  /** When the carton was received (separate from createdAt for clarity). */
  receivedAt?: { seconds: number; nanoseconds: number } | Date;
  /** When a receive was voided (undo / correction). */
  voidedAt?: { seconds: number; nanoseconds: number } | Date;
  voidedBy?: string | null;
  voidReason?: string | null;
  /** Last receive correction (supervisor or pre-putaway edit). */
  correctedAt?: { seconds: number; nanoseconds: number } | Date;
  correctedBy?: string | null;
  createdAt?: { seconds: number; nanoseconds: number } | Date;
  updatedAt?: { seconds: number; nanoseconds: number } | Date;
}

/** Physical pallet (mixed-SKU grouping) — `warehouses/{id}/pallets/{palletId}`. */
export interface WarehousePalletDoc {
  id: string;
  palletCode: string;
  status: WarehousePalletStatus;
  binId?: string | null;
  barcode: string;
  /** Carrier tracking number captured at receiving. */
  trackingNumber?: string | null;
  carrier?: string | null;
  notes?: string | null;
  photoUrl?: string | null;
  receivedBy?: string | null;
  stagingArea?: string | null;
  receiveMode?: WarehouseReceiveMode | null;
  putawayDisposition?: WarehousePutawayDisposition | null;
  crossdockDispatchStatus?: CrossdockDispatchStatus | null;
  crossdockReadyToDispatchAt?: { seconds: number; nanoseconds: number } | Date;
  crossdockDispatchedAt?: { seconds: number; nanoseconds: number } | Date;
  crossdockCourierTracking?: string | null;
  crossdockLinkedShipmentRequestId?: string | null;
  /** Cross-dock pallet received closed — contents unknown until putaway. */
  isClosedCrossdock?: boolean;
  /** True when received via Returns (not inbound). */
  isReturnReceive?: boolean;
  /** Client when known at receive (optional). */
  clientId?: string | null;
  /** Display name when client typed manually (no system user). */
  receivedForClient?: string | null;
  /** Auto lot at cross-dock receive, e.g. LOT-XDOCK20260603042 */
  receiveLot?: string | null;
  receivedAt?: { seconds: number; nanoseconds: number } | Date;
  createdAt?: { seconds: number; nanoseconds: number } | Date;
  updatedAt?: { seconds: number; nanoseconds: number } | Date;
}

/** Cycle count style — see `docs/BARCODE_SCANNING/03_WAREHOUSE_WORKFLOW_V2.md` Part 8. */
export type WarehouseCycleCountType = "spot" | "abc" | "full" | "quick";

export type WarehouseCycleCountTaskStatus =
  | "open"
  | "in_progress"
  | "completed"
  | "cancelled";

export type WarehouseCycleCountVarianceReason =
  | "miscount" // legacy
  | "damaged_not_recorded"
  | "found_stock"
  | "missing_stock"
  | "found_missing_stock"
  | "found_additional_stock"
  | "mislabeled"
  | "other";

export type WarehouseCycleCountResolveStatus =
  | "applied"
  | "acknowledged"
  | "miscount" // legacy
  | "found_missing_stock"
  | "found_additional_stock";

export type WarehouseCycleCountResolveAction =
  | "apply_stock"
  | "acknowledge"
  | "miscount" // legacy
  | "found_missing_stock"
  | "found_additional_stock";

export interface WarehouseCycleCountExpectedLine {
  key: string;
  sku: string;
  lot: string | null;
  expiry: string | null;
  condition: "good" | "damaged";
  productTitle: string | null;
  expectedQty: number;
  cartonIds: string[];
  cartonCodes: string[];
}

export interface WarehouseCycleCountCountedLine {
  key: string;
  sku: string;
  lot: string | null;
  condition: "good" | "damaged";
  expectedQty: number;
  countedQty: number;
  variance: number;
  varianceReason?: WarehouseCycleCountVarianceReason | null;
  varianceNotes?: string | null;
  /** Admin resolution from cycle count report. */
  resolveStatus?: WarehouseCycleCountResolveStatus | null;
  resolveAction?: WarehouseCycleCountResolveAction | null;
  resolveNotes?: string | null;
  resolvedAt?: { seconds: number; nanoseconds: number } | Date | null;
  resolvedBy?: string | null;
  resolveDetail?: string | null;
}

export interface WarehouseCycleCountBinResult {
  binId: string;
  binPath: string;
  expectedLines: WarehouseCycleCountExpectedLine[];
  scannedCartonIds: string[];
  scannedCartonCodes: string[];
  countedLines: WarehouseCycleCountCountedLine[];
  hasVariance: boolean;
  submittedAt?: { seconds: number; nanoseconds: number } | Date;
  submittedBy?: string | null;
  notes?: string | null;
}

/** `warehouses/{id}/cycleCountTasks/{taskId}` */
export interface WarehouseCycleCountTaskDoc {
  id: string;
  warehouseId: string;
  type: WarehouseCycleCountType;
  status: WarehouseCycleCountTaskStatus;
  title: string;
  binIds: string[];
  binPaths: string[];
  completedBinIds: string[];
  binResults: WarehouseCycleCountBinResult[];
  createdBy?: string | null;
  createdAt?: { seconds: number; nanoseconds: number } | Date;
  startedAt?: { seconds: number; nanoseconds: number } | Date;
  completedAt?: { seconds: number; nanoseconds: number } | Date;
  cancelledAt?: { seconds: number; nanoseconds: number } | Date;
  notes?: string | null;
}

export type UserFeature =
  | "view_dashboard"
  | "view_inventory"
  | "shipped_orders"
  | "create_shipment"
  | "buy_labels"
  | "upload_labels"
  | "track_shipment"
  | "view_invoices"
  | "view_reports"
  | "restock_summary"
  | "delete_logs"
  | "modification_logs"
  | "disposed_inventory"
  | "quarantine_inventory"
  | "my_pricing"
  | "client_documents"
  /** Opt-in: LEXI™ client assistant. Not granted by default — admin enables per client. */
  | "lexi_assistant"
  /** Opt-in: client can create limited team logins. Not granted by default — admin enables per client. */
  | "team_access"
  | "integrations"
  | "integration_shopify"
  | "integration_ebay"
  | "integration_amazon"
  | "integration_tiktok"
  | "integration_etsy"
  | "integration_woocommerce"
  | "integration_shipstation"
  | "integration_veeqo"
  | "view_shopify_orders"
  | "view_ebay_orders"
  | "view_amazon_orders"
  | "view_shipstation_orders"
  | "view_veeqo_orders"
  | "view_woocommerce_orders"
  | "view_tiktok_orders"
  | "view_etsy_orders"
  | "request_product_returns"
  | "csv_import_inbound"
  | "csv_import_outbound"
  | "csv_import_buy_labels"
  | "csv_import_dispose"
  | "csv_import_product_returns"
  | "affiliate_dashboard"
  | "admin_dashboard"
  | "manage_users"
  | "manage_invoices"
  | "manage_labels"
  | "manage_quotes"
  | "manage_pricing"
  | "manage_documents"
  | "manage_product_returns"
  | "manage_dispose_requests"
  | "manage_shopify_orders"
  | "manage_ebay_orders"
  | "manage_shipstation_orders"
  | "manage_veeqo_orders"
  | "manage_woocommerce_orders"
  | "manage_tiktok_orders"
  | "manage_etsy_orders"
  | "manage_amazon_orders"
  | "manage_inventory_admin"
  | "manage_notifications"
  | "ops_dashboard"
  | "ops_receive"
  | "ops_putaway"
  | "ops_move"
  | "ops_pick"
  | "ops_pack"
  | "ops_count"
  | "ops_returns"
  | "ops_supervisor"
  | "ops_view_expected_inbound"
  | "manage_inbound_tracker"
  | "manage_outbound_tracker"
  | "manage_affiliate";

/** Membership role within a white-label organization (partner side). */
export type OrganizationMemberRole = "org_owner" | "org_admin" | "org_staff" | "org_client";

/** PrepCorex staff assigned into an Agency org (Phase 7 co-manage). */
export type AgencyStaffRole = "ops" | "admin" | "full";

export interface OrganizationAgencyStaff {
  uid: string;
  email?: string | null;
  name?: string | null;
  role: AgencyStaffRole;
  active: boolean;
  assignedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  assignedBy?: string | null;
  revokedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  revokedBy?: string | null;
}

/** Org-scoped audit events (Agency assign, pack, connectors, status, etc.). */
export type OrganizationAuditEventType =
  | "agency_staff_assigned"
  | "agency_staff_revoked"
  | "agency_staff_updated"
  | "org_status_changed"
  | "org_pack_updated"
  | "org_connectors_updated"
  | "org_stripe_updated"
  | "org_user_linked"
  | "org_operators_provisioned"
  | "org_branding_updated"
  | "org_legal_document_updated"
  | "org_partner_setup_completed"
  | "org_note";

export interface OrganizationAuditEvent {
  id: string;
  organizationId: string;
  type: OrganizationAuditEventType;
  action?: string | null;
  description?: string | null;
  actorUserId?: string | null;
  targetUserId?: string | null;
  metadata?: Record<string, unknown> | null;
  occurredAt: string;
}

export interface UserProfile {
  uid: string;
  email: string | null;
  name: string | null;
  phone: string | null;
  password?: string | null;
  companyName?: string | null;
  /** Optional override for the name on inbound warehouse shipments (defaults to company name). */
  inboundShippingName?: string | null;
  ein?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  zipCode?: string | null;
  profilePictureUrl?: string | null;
  role: UserRole; // Legacy single role (for backward compatibility)
  roles?: UserRole[]; // New array format for multiple roles
  features?: UserFeature[]; // Granted features
  status?: UserStatus; // Optional for backward compatibility
  /** Last successful login for client inactivity tracking (ISO / Firestore timestamp). */
  lastLoginAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  lockedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  disabledAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  /** Why the account was locked/disabled (`inactivity` or `manual`). */
  accountStatusReason?: "inactivity" | "manual" | null;
  /** When true, user must verify email via Firebase before login (new registrations only). */
  emailVerificationRequired?: boolean;
  /**
   * Admin override: allow this user to use the app without verifying email yet.
   * They can still verify later via the normal email link.
   */
  emailVerificationDeferredByAdmin?: boolean;
  createdAt?: Date;
  approvedAt?: Date;
  deletedAt?: Date;
  stripeCustomerId?: string | null;
  stripeCustomerUpdatedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  /** Unique 5-digit display ID for clients (e.g. 10001). Shown with name in admin. */
  clientId?: string | null;
  referredByAgentId?: string; // ID of the commission agent who referred this user
  referralCode?: string; // Unique referral code for commission agents
  socialProfile?: string; // Social media profile URL
  salesExperience?: string[]; // Array of sales experience types
  referralSource?: string; // How they heard about the program
  /** Location IDs assigned to this user (used for Assign Location and sub admin scope). */
  locations?: string[];
  /** Sub admin only: location IDs this sub admin manages. */
  managedLocationIds?: string[];
  /** Sub admin only: user UIDs explicitly assigned to this sub admin (they can manage these users). */
  assignedUserIds?: string[];
  /** Warehouse ops: Firestore `warehouses/{id}` doc ids this user may work in (admin-assigned). */
  assignedWarehouseIds?: string[];
  /** True when at least one ready training video is assigned to this client. */
  hasTrainingVideos?: boolean;
  /** Client (user role): set when user accepts MSA; unlocks default features. */
  accountActivatedAt?: { seconds: number; nanoseconds: number } | Date | null;
  /** Snapshot of client details at MSA acceptance (for agreement document). */
  msaClientDetails?: {
    legalName: string;
    companyName: string;
    address: string;
    email: string;
    phone: string;
  } | null;
  /** MSA effective date (ISO string). */
  msaEffectiveDate?: string | null;
  /** Frozen MSA legal template content accepted at activation (for signed PDF export). */
  msaDocumentSnapshot?: PlatformDocument | null;
  /** Client onboarding: business type selected at activation. */
  businessType?: string | null;
  /** Client onboarding: services the client needs. */
  servicesNeeded?: string[] | null;
  /** Client onboarding: estimated monthly sales volume band. */
  salesVolume?: string | null;
  /** Normalized keys for uniqueness enforcement. */
  companyNameKey?: string | null;
  einKey?: string | null;
  phoneKey?: string | null;
  /** Set when business + services profile steps are completed (before MSA). */
  onboardingProfileCompletedAt?: { seconds: number; nanoseconds: number } | Date | null;
  /** MSA acceptance record at account activation. */
  msaAcceptance?: {
    version: number;
    effectiveAt?: string | null;
    acceptedAt?: { seconds: number; nanoseconds: number } | Date | string | null;
    acceptMsa: boolean;
    acceptSchedules: boolean;
    authorityConfirmed: boolean;
    legalName?: string | null;
  } | null;
  /** Client team login: Firestore uid of the owning client account. */
  clientAccountOwnerUid?: string | null;
  /** Admin cap on team logins for this client. Empty means no extra cap. */
  teamAccessLimit?: number | null;
  /** True when this login works inside another client's account. */
  isClientDelegate?: boolean;
  /** Real signed-in uid when `uid` is proxied to the client account. */
  actorUid?: string | null;
  /** Who created this delegated login. */
  createdByUid?: string | null;
  /** Assigned pricing profile id (`standard`, `wholesale`, … or `custom_{uid}`). */
  pricingProfileId?: string | null;
  /** Product-base vs pallet-base storage billing (PrepCorex). */
  storageType?: "product_base" | "pallet_base" | null;
  /**
   * Cartons received toward the next billable pallet (carton mode).
   * Every 10 pending cartons creates 1 storage pallet.
   */
  pendingStorageCartons?: number | null;
  /** Buy Labels: purchase limit (default) or prepaid wallet + period spend cap. */
  labelBilling?: LabelBillingSettings | null;
  /**
   * Outbound / marketplace invoice channel.
   * When `prepcorexCreateInvoice` is false, PrepCorex hides Create Invoice and
   * lines roll into a CRM `external_invoices` draft instead.
   */
  outboundBilling?: OutboundBillingSettings | null;
  /**
   * White-label organization this user belongs to.
   * PrepCorex master org id is `prepcorex`. Missing = treat as master until backfill.
   */
  organizationId?: string | null;
  /** Partner-admin / staff role inside the organization (not platform admin). */
  organizationRole?: OrganizationMemberRole | null;
  /**
   * Agency orgs this PrepCorex operator co-manages (Phase 7).
   * Primary home org stays master; does not replace organizationId.
   */
  agencyOrgIds?: string[] | null;
  /**
   * Denormalized org feature-pack ceiling (Phase 4).
   * null/undefined = no ceiling (PrepCorex master). Array (even empty) = partner clamp.
   */
  organizationAllowedFeatures?: UserFeature[] | null;
  /** Denormalized: partner Warehouse Ops pack on/off. null = unconstrained (master). */
  organizationWarehouseOpsEnabled?: boolean | null;
}

/** White-label partner commercial model. */
export type OrganizationModel = "subscription" | "agency";

/** Org lifecycle — Draft until domain/branding ready; Active for live partners. */
export type OrganizationStatus = "draft" | "active" | "suspended";

/** Branding shown on partner domain (Phase 3). */
export interface OrganizationBranding {
  appName?: string | null;
  logoUrl?: string | null;
  faviconUrl?: string | null;
  /** Hex color e.g. #0f2744 — applied as CSS --primary on partner hosts. */
  primaryColor?: string | null;
  emailFromName?: string | null;
  /** Short line under the logo on login. */
  loginTagline?: string | null;
  /** Support contact shown on partner auth screens. */
  supportEmail?: string | null;
}

/**
 * Feature pack = ceiling of UserFeatures this org may grant to its users.
 * Empty / missing on master org means “no ceiling” (full PrepCorex).
 */
export interface OrganizationFeaturePack {
  /** Client + admin/ops features allowed for this org. */
  allowedFeatures: UserFeature[];
  /** Convenience flag — Warehouse Ops pack on/off. */
  warehouseOpsEnabled?: boolean;
}

/** How a white-label usage cap is counted. */
export type UsageLimitPeriod = "monthly" | "lifetime" | "unlimited";

/**
 * Super Admin caps for a white-label partner’s end clients.
 * Missing fields resolve to partner defaults. Period `unlimited` ignores the number.
 * Seat / affiliate `0` blocks new accounts.
 */
export interface OrganizationUsageLimits {
  /** Max end-client users (role user, not partner operators). Default 0. */
  maxClientUsers?: number | null;
  /** Max inbound requests per client user. Default 10. */
  maxInboundsPerUser?: number | null;
  inboundLimitPeriod?: UsageLimitPeriod | null;
  /** @deprecated Use maxInboundsPerUser + inboundLimitPeriod. */
  maxInboundsPerUserPerMonth?: number | null;
  /** Max outbound requests per client user. Default 10. */
  maxOutboundsPerUser?: number | null;
  outboundLimitPeriod?: UsageLimitPeriod | null;
  /** @deprecated Use maxOutboundsPerUser + outboundLimitPeriod. */
  maxOutboundsPerUserPerMonth?: number | null;
  /** Max SKUs currently in stock per client. Deleting a SKU frees a slot. Default 5. */
  maxProductSkusPerUser?: number | null;
  maxDisposePerUser?: number | null;
  disposeLimitPeriod?: UsageLimitPeriod | null;
  maxQuarantinePerUser?: number | null;
  quarantineLimitPeriod?: UsageLimitPeriod | null;
  maxProductReturnsPerUser?: number | null;
  productReturnsLimitPeriod?: UsageLimitPeriod | null;
  /** Lifetime Buy Labels spend cap in USD. Default 100. Null = unlimited. */
  maxBuyLabelsSpendDollars?: number | null;
  /** Partner-wide Buy Labels markup in USD. Null = existing per-client / default markup. */
  buyLabelsMarkupDollars?: number | null;
  /** @deprecated Monthly purchase-count cap. Dollar spend cap is the white-label control. */
  maxBuyLabelsPerUserPerMonth?: number | null;
  /** Total connected stores across assigned integrations. Default 1. */
  maxStoreConnectionsPerUser?: number | null;
  maxInboundTrackerEntries?: number | null;
  maxOutboundTrackerEntries?: number | null;
  /** Max commission agents for this partner. Default 0. */
  maxAffiliates?: number | null;
}

/** Stripe Connect Express status stored on the organization. */
export type OrganizationStripeConnectStatus =
  | "not_connected"
  | "pending"
  | "active"
  | "restricted"
  | "disabled";

export interface OrganizationStripeConnect {
  accountId?: string | null;
  status: OrganizationStripeConnectStatus;
  chargesEnabled?: boolean;
  payoutsEnabled?: boolean;
  detailsSubmitted?: boolean;
  connectedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  lastSyncedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  connectedBy?: string | null;
}

/** Public SMTP connector view (password never returned). */
export interface OrganizationSmtpConnector {
  enabled: boolean;
  host?: string | null;
  port?: number;
  secure?: boolean;
  user?: string | null;
  fromEmail?: string | null;
  fromName?: string | null;
  hasPassword?: boolean;
  updatedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  updatedBy?: string | null;
}

/** Public Google Drive connector view (refresh token never returned). */
export interface OrganizationGoogleDriveConnector {
  connected: boolean;
  email?: string | null;
  rootFolderName?: string | null;
  hasRefreshToken?: boolean;
  connectedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  connectedBy?: string | null;
  disabled?: boolean;
}

/** Public partner Stripe API-key connector view (secret key never returned). */
export interface OrganizationStripeApiConnector {
  connected: boolean;
  publishableKey?: string | null;
  hasSecretKey?: boolean;
  mode?: "test" | "live" | null;
  accountName?: string | null;
  connectedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  connectedBy?: string | null;
  lastVerifiedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
}

export interface OrganizationConnectors {
  smtp?: OrganizationSmtpConnector | null;
  googleDrive?: OrganizationGoogleDriveConnector | null;
  stripe?: OrganizationStripeApiConnector | null;
}

/** Top-level Firestore `organizations/{organizationId}` document. */
export interface Organization {
  id: string;
  name: string;
  model: OrganizationModel;
  status: OrganizationStatus;
  /** Partner hostname, e.g. app.partnercompany.com (required before go-live). */
  primaryDomain?: string | null;
  domainVerified?: boolean;
  branding?: OrganizationBranding | null;
  featurePack?: OrganizationFeaturePack | null;
  /** Super Admin–set usage caps for this white-label partner’s clients. */
  usageLimits?: OrganizationUsageLimits | null;
  /** Legacy partner Stripe Connect account. Buy Labels stay on PrepCorex Stripe. */
  stripeConnect?: OrganizationStripeConnect | null;
  /** Partner SMTP / Google Drive / Stripe API-key connectors. Secrets encrypted server-side. */
  connectors?: OrganizationConnectors | null;
  /** Set when the partner owner/admin finishes the first-login setup wizard. */
  partnerSetupCompletedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  partnerSetupCompletedBy?: string | null;
  /** Partner owner contact (invited as org admin). */
  ownerEmail?: string | null;
  ownerUserId?: string | null;
  /** True for the PrepCorex platform org — never delete. */
  isMaster?: boolean;
  createdAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  updatedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  createdBy?: string | null;
  notes?: string | null;
}

/** Per-client outbound invoice routing (stored on `users/{uid}.outboundBilling`). */
export interface OutboundBillingSettings {
  /**
   * Default true. When false: no PrepCorex Create Invoice; admin adds services
   * after dispatch and lines append to one open CRM draft invoice.
   */
  prepcorexCreateInvoice?: boolean;
}

/** `limit` = card only; `wallet` = prepaid wallet only; `both` = user chooses card or wallet. */
export type LabelBillingMode = "limit" | "wallet" | "both";
export type LabelBillingPeriod = "daily" | "weekly" | "monthly" | "yearly";

export type LabelApiFeeCadence = "monthly" | "onetime";
export type LabelApiFeeStatus = "unpaid" | "pending" | "paid" | "rejected";

/** Admin-configured Buy Labels API access fee (nested under `labelBilling.apiFee`). */
export interface LabelApiFeeSettings {
  enabled: boolean;
  cadence: LabelApiFeeCadence;
  amountCents: number;
  status: LabelApiFeeStatus;
  /** When the current paid period started (ISO). */
  paidAtIso?: string | null;
  /** Monthly: access valid until this ISO instant. One-time: null after paid. */
  paidUntilIso?: string | null;
  lastPaymentRequestId?: string | null;
  lastRejectionReason?: string | null;
}

/** Per-user Buy Labels billing (stored on `users/{uid}.labelBilling`). */
export interface LabelBillingSettings {
  /** Buy Labels: `limit` = card only; `wallet` = wallet only; `both` = card or wallet. */
  mode: LabelBillingMode;
  /** ISO instant when the optional 30-day Buy Label trial window started (legacy wallet+trial). */
  trialStartedAtIso?: string | null;
  /** When true, trial card path is hidden (typical for wallet-only accounts). */
  trialDisabled?: boolean;
  /** Cap for card / trial purchases in the current calendar period. Cents. */
  limitAmountCents: number;
  period: LabelBillingPeriod;
  /** Trial spend counted in the current `periodKey`. */
  periodUsedCents: number;
  /** Wallet spend counted in the current `periodKey`. */
  walletPeriodUsedCents?: number;
  /** Optional wallet period spend cap; defaults to `limitAmountCents`. Cents. */
  walletSpendLimitCents?: number;
  /** Calendar key for the active period (e.g. `2026-08`, `2026-W32`). */
  periodKey: string;
  /** Prepaid wallet balance in cents. */
  walletBalanceCents?: number;
  /** Admin margin added to carrier rates (cents). Default 15 ($0.15). */
  markupCents: number;
  /** When true, client can fetch Shippo rates. Default true. */
  allowShippo: boolean;
  /** When true, client can fetch all ShipBest logistics products (incl. GOFO). Default true. */
  allowShipbest: boolean;
  /** Optional API fee gate for Buy Labels access. */
  apiFee?: LabelApiFeeSettings;
}

export type LabelApiFeePaymentStatus = "pending" | "approved" | "rejected" | "cancelled";

/** Client ACH/Zelle API-fee payment request (`users/{uid}/labelApiFeePaymentRequests`). */
export interface LabelApiFeePaymentRequest {
  id: string;
  userId: string;
  userName: string;
  status: LabelApiFeePaymentStatus;
  amountCents: number;
  cadence: LabelApiFeeCadence;
  note?: string | null;
  receiptUrls: string[];
  adminEvidenceUrls?: string[];
  rejectionReason?: string | null;
  paymentMethod: "ach_zelle";
  requestedAt: any;
  requestedBy: string;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: any;
}

export type LabelWalletTopupStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface LabelWalletTopupRequest {
  id: string;
  userId: string;
  userName: string;
  status: LabelWalletTopupStatus;
  /** Optional amount the client claims they sent (cents). Admin enters final credit on approve. */
  claimedAmountCents?: number | null;
  note?: string | null;
  receiptUrls: string[];
  adminEvidenceUrls?: string[];
  creditedAmountCents?: number | null;
  rejectionReason?: string | null;
  requestedAt: any;
  requestedBy: string;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: any;
}

export type LabelWalletLedgerType =
  | "topup"
  | "reissue_credit"
  | "admin_adjust"
  | "purchase"
  | "purchase_refund"
  | "period_reset"
  | "api_fee";

export interface LabelWalletLedgerEntry {
  id: string;
  userId: string;
  type: LabelWalletLedgerType;
  /** Signed cents: +credit / −debit. */
  amountCents: number;
  balanceAfterCents?: number | null;
  periodUsedAfterCents?: number | null;
  reason?: string | null;
  receiptUrls?: string[];
  adminEvidenceUrls?: string[];
  topupRequestId?: string | null;
  labelPurchaseId?: string | null;
  createdAt: any;
  createdBy: string;
  createdByName?: string | null;
}

/** User account audit trail event types (`users/{uid}/auditTrail`). */
export type UserAuditEventType =
  | "account_created"
  | "sign_in"
  | "sign_out"
  | "account_approved"
  | "profile_completed"
  | "account_activated"
  | "user_action";

export interface UserAuditEvent {
  id: string;
  userId: string;
  type: UserAuditEventType;
  /** Human-readable label for `user_action` and optional detail for lifecycle events. */
  action?: string | null;
  description?: string | null;
  occurredAt: string;
  ipAddress?: string | null;
  region?: string | null;
  userAgent?: string | null;
  sessionId?: string | null;
  sessionStartedAt?: string | null;
  /** Elapsed ms from session start at time of event. */
  sessionDurationMs?: number | null;
  /** Admin uid when an admin performed an action on behalf of / for this user. */
  performedByUid?: string | null;
  metadata?: Record<string, unknown> | null;
  /** True when reconstructed from profile timestamps (no live log existed). */
  synthetic?: boolean;
}

/** One entry in the inventory / inbound remarks timeline (client-visible). */
export type InventoryRemarksLogEntry = {
  id: string;
  text?: string | null;
  imageUrls?: string[];
  at?: { seconds: number; nanoseconds: number } | string | Date;
  by?: string | null;
  byName?: string | null;
    source?:
      | "admin_receive"
      | "admin_close"
      | "admin_note"
      | "warehouse_receive"
      | "inbound_receive"
      | string;
  inventoryRequestId?: string | null;
  goodQty?: number | null;
};

export interface InventoryItem {
  id: string;
  productName: string;
  /** Sellable good units (updated on warehouse putaway — Option B). */
  quantity: number;
  /** Non-sellable damaged units currently at warehouse (quarantine / hold). */
  damagedQuantity?: number;
  dateAdded: {
    seconds: number;
    nanoseconds: number;
  } | string;
  /** Bumped on restock / putaway so the inventory list can surface recent activity. */
  updatedAt?: {
    seconds: number;
    nanoseconds: number;
  } | string | Date;
  status: 'In Stock' | 'Out of Stock';
  /** Set when item is synced from an external integration (read-only in inventory list). */
  source?: 'shopify' | 'ebay' | 'woocommerce' | 'tiktok' | 'amazon' | 'etsy';
  shopifyVariantId?: string;
  shopifyProductId?: string;
  /** Shopify inventory_item_id (for inventory_levels API and webhooks). */
  shopifyInventoryItemId?: string;
  shop?: string;
  /** WooCommerce linked catalog item */
  woocommerceConnectionId?: string;
  woocommerceProductId?: string;
  woocommerceVariationId?: string;
  woocommerceStoreUrl?: string;
  /** TikTok Shop linked catalog item */
  tiktokShopId?: string;
  tiktokConnectionId?: string;
  tiktokProductId?: string;
  tiktokSkuId?: string;
  /** Etsy linked listing */
  etsyShopId?: string;
  etsyConnectionId?: string;
  etsyListingId?: string;
  etsySkuId?: string;
  /** eBay linked listing / offer */
  ebayConnectionId?: string;
  ebayOfferId?: string;
  ebayListingId?: string;
  /** Amazon linked seller listing (SKU + marketplace) */
  amazonConnectionId?: string;
  amazonSellerSku?: string;
  amazonAsin?: string;
  amazonMarketplaceId?: string;
  sku?: string;
  /** Set true when the client fills a missing SKU once from the Inventory table. */
  skuSetFromInventory?: boolean;
  skuSetFromInventoryAt?: { seconds: number; nanoseconds: number } | string | Date;
  retailIdentifier?: string;
  expiryDate?: { seconds: number; nanoseconds: number } | string | Date;
  /**
   * Per-receive expiry lots for FEFO. Each restock with a different expiry
   * adds/updates a batch so the Expiry column and FEFO tab can show all dates.
   */
  expiryBatches?: Array<{
    expiry: string;
    quantity: number;
    lot?: string | null;
    requestId?: string | null;
  }>;
  /**
   * Sellable lots that are currently held in quarantine (client inventory view).
   * Populated when a quarantine request is completed; used for release/dispose by batch.
   */
  quarantinedExpiryBatches?: Array<{
    expiry: string;
    quantity: number;
    lot?: string | null;
    requestId?: string | null;
  }>;
  /** Optional per-unit packaged dimensions (inches) for outbound box suggestions. */
  unitLengthIn?: number;
  unitWidthIn?: number;
  unitHeightIn?: number;
  /** Optional per-unit weight (lb) for outbound box suggestions. */
  unitWeightLb?: number;
  imageUrl?: string;
  imageUrls?: string[];
  /** Warehouse receive / dock photos — shown under Remarks, not the product thumbnail. */
  remarksImageUrls?: string[];
  /**
   * Structured remarks timeline (admin/warehouse receive + close notes).
   * Prefer this in the Remarks dialog; legacy `remarks` / `remarksImageUrls` stay in sync.
   */
  remarksLog?: InventoryRemarksLogEntry[];
  /** When warehouse putaway first added this stock to the client inventory. */
  receivingDate?: { seconds: number; nanoseconds: number } | string | Date;
  /** Most recent time units were added to this item's quarantine balance. */
  quarantineAt?: { seconds: number; nanoseconds: number } | string | Date;
  /** Inbound inventory request that created/restocked this item. */
  sourceRequestId?: string;
  remarks?: string;
  /** Copied from approved inbound request; refreshed on same 6-hour schedule. */
  inboundTrackings?: InboundTrackingEntry[];
  /** Units received per tracking — mirrored from the source inbound request. */
  receivedByTracking?: InboundReceivedByTrackingEntry[];
  /** Internal warehouse location (admin-facing operations). */
  locationId?: string;
  /** Internal per-location quantity allocation (admin-facing, hidden from user UI). */
  locationQuantities?: Record<string, number>;
  /**
   * When this row was merged into another product (keeper). Qty is usually 0;
   * history logs stay on this doc id and are also shown on the keeper via mergedFromInventoryIds.
   */
  mergedIntoInventoryId?: string | null;
  /** Inventory doc ids that were merged into this keeper (history reads include them). */
  mergedFromInventoryIds?: string[];
  mergedAt?: { seconds: number; nanoseconds: number } | string | Date;
}

/** Admin-only internal transfer between warehouse locations. */
export interface InventoryTransfer {
  id: string;
  inventoryId: string;
  productName: string;
  sku?: string;
  quantity: number;
  fromLocationId: string;
  toLocationId: string;
  fromLocationName?: string;
  toLocationName?: string;
  reason?: string;
  movedBy?: string;
  movedAt?: { seconds: number; nanoseconds: number } | string | Date;
  /** Default/legacy = quantity-only move; site_move = Internal Move (site-to-site). */
  kind?: "location_qty" | "site_move";
  /** Linked `internalMoveRequests/{id}` when kind is site_move. */
  requestId?: string;
}

export type InternalMoveUserScope = "one" | "some" | "all";

export type InternalMoveRequestStatus =
  | "pending"
  | "in_progress"
  | "awaiting_putaway"
  | "completed"
  | "cancelled";

export type InternalMoveProcessMode = "admin_approve" | "ops_confirm";

/** One product line on an internal site-to-site move request. */
export interface InternalMoveRequestLine {
  userId: string;
  userName?: string;
  inventoryId: string;
  productName: string;
  sku?: string;
  quantity: number;
  /** Source carton ids resolved at process time (filled after process). */
  sourceCartonIds?: string[];
  /** Destination carton ids created at process time. */
  destCartonIds?: string[];
  error?: string;
}

/**
 * Admin Internal Move (site → site).
 * Collection: `internalMoveRequests/{requestId}`
 */
export interface InternalMoveRequest {
  id: string;
  fromLocationId: string;
  toLocationId: string;
  fromLocationName?: string;
  toLocationName?: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  fromWarehouseCode?: string;
  toWarehouseCode?: string;
  userScope: InternalMoveUserScope;
  userIds: string[];
  lines: InternalMoveRequestLine[];
  reason?: string;
  status: InternalMoveRequestStatus;
  createdBy: string;
  createdByName?: string;
  createdAt?: { seconds: number; nanoseconds: number } | string | Date;
  processedBy?: string;
  processedByName?: string;
  processedAt?: { seconds: number; nanoseconds: number } | string | Date;
  processMode?: InternalMoveProcessMode;
  /** Dest carton refs written on process: `{ warehouseId, cartonId, cartonCode }`. */
  movedCartonRefs?: Array<{
    warehouseId: string;
    cartonId: string;
    cartonCode: string;
    userId: string;
    inventoryId: string;
  }>;
  cancelledAt?: { seconds: number; nanoseconds: number } | string | Date;
  cancelReason?: string;
}

/** User request to add inventory (pending/approved/rejected). */
export interface InventoryRequest {
  id: string;
  userId?: string;
  userName?: string;
  inventoryType: "product" | "box" | "pallet" | "container";
  productName: string;
  /** Requested units (user submit). Kept after approve; use with receivedQuantity for display. */
  quantity: number;
  requestedQuantity?: number;
  /** Units actually received (set on admin approve). Stock uses this value. */
  receivedQuantity?: number;
  /** Links inventory row to the approved inbound request. */
  sourceRequestId?: string;
  sku?: string;
  /** Single optional field for UPC / EAN / FNSKU / ASIN (whatever the client uses). */
  retailIdentifier?: string;
  /** Calendar expiry when applicable (stored as Firestore Timestamp on write). */
  expiryDate?: { seconds: number; nanoseconds: number } | string | Date;
  /** Optional per-unit packaged dimensions (inches) for outbound box suggestions. */
  unitLengthIn?: number;
  unitWidthIn?: number;
  unitHeightIn?: number;
  /** Optional per-unit weight (lb) for outbound box suggestions. */
  unitWeightLb?: number;
  productSubType?: "new" | "restock";
  productId?: string;
  productEntryMode?: "single" | "variants";
  color?: string;
  size?: string;
  variantLabel?: string;
  parentProductName?: string;
  addDate?: { seconds: number; nanoseconds: number } | string;
  requestedAt?: { seconds: number; nanoseconds: number } | string;
  receivingDate?: { seconds: number; nanoseconds: number } | string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  requestedBy?: string;
  approvedBy?: string;
  approvedAt?: { seconds: number; nanoseconds: number } | string;
  rejectedBy?: string;
  rejectedAt?: { seconds: number; nanoseconds: number } | string;
  cancelledBy?: string;
  cancelledAt?: { seconds: number; nanoseconds: number } | string;
  /** Required when the client cancels a pending inbound request. */
  cancellationReason?: string;
  /** Optional when admin rejects an inbound request. */
  rejectionReason?: string;
  /** Optional admin rejection evidence photos — visible to the client when present. */
  rejectionEvidenceUrls?: string[];
  remarks?: string;
  imageUrl?: string;
  imageUrls?: string[];
  /** Dock receive photos linked at warehouse — shown in inventory Remarks. */
  remarksImageUrls?: string[];
  /** Structured remarks timeline for inbound receive / close (client-visible). */
  remarksLog?: InventoryRemarksLogEntry[];
  /** Carrier tracking numbers client adds while inbound is pending or in transit to warehouse. */
  inboundTrackings?: InboundTrackingEntry[];
  /**
   * Units received attributed to each tracking (partial / multi-tracking).
   * Shown on inbound evidence; admin can set at receive or edit later.
   */
  receivedByTracking?: InboundReceivedByTrackingEntry[];
  /** Warehouse inbound v2: open until fully received or manually closed. */
  fulfillmentStatus?: "open" | "closed";
  /** Where approval entered the shared warehouse workflow. */
  approvalSource?: "admin_dashboard" | "warehouse_ops";
  /** Which interface completed the shared receive/putaway operation. */
  warehouseProcessedVia?: "admin_dashboard" | "warehouse_ops";
  warehouseProcessedBy?: string | null;
  warehouseProcessedAt?: { seconds: number; nanoseconds: number } | string;
  /** Marks requests created after the shared warehouse inbound workflow. */
  inboundWorkflowVersion?: number;
  /**
   * Set at admin approve (product inbound / restock). Both modes use warehouse receive + putaway.
   * - `normal` (default): standard dock receive/putaway for this request’s own qty.
   * - `partial`: same warehouse workflow when stock may arrive across multiple lots.
   */
  inboundReceiveMode?: "normal" | "partial";
  /** Good units put away to warehouse (client sellable stock source). */
  warehouseGoodReceivedQty?: number;
  /** Damaged units put away to quarantine / hold. */
  warehouseDamagedReceivedQty?: number;
  /**
   * Last good putaway destination for this open inbound — reused on later
   * partial receives (admin / warehouse) so stock keeps landing in the same bin.
   */
  lastGoodPutawayWarehouseId?: string | null;
  lastGoodPutawayBinId?: string | null;
  lastGoodPutawayBinPath?: string | null;
  lastGoodPutawayAreaCode?: string | null;
  /** Last damaged / quarantine putaway destination for partial receives. */
  lastDamagedPutawayWarehouseId?: string | null;
  lastDamagedPutawayBinId?: string | null;
  lastDamagedPutawayBinPath?: string | null;
  lastDamagedPutawayAreaCode?: string | null;
  closedAt?: { seconds: number; nanoseconds: number } | string;
  closedBy?: string;
  closeReason?: string;
  /** Optional admin note when closing (shown to the client on inventory remarks). */
  closeRemarks?: string | null;
  /** When part of a batched inbound submission. */
  batchId?: string;
  batchLineId?: string;
}

/** How inbound freight arrives (optional, batch-level). */
export type InboundShipmentType = "carton" | "pallet" | "container" | "package";

/** What is inside the inbound shipment (optional, batch-level). */
export const INBOUND_LOAD_CONTENTS_OPTIONS = ["carton", "pallet", "both"] as const;
export type InboundLoadContents = (typeof INBOUND_LOAD_CONTENTS_OPTIONS)[number];

export type InboundBatchStatus = "pending" | "partial" | "completed" | "cancelled";

export type InboundImportJobStatus =
  | "uploading"
  | "queued"
  | "processing"
  | "cancelling"
  | "completed"
  | "cancelled"
  | "failed";

/** Parent doc for a multi-line inbound submission (`users/{uid}/inboundBatches`). */
export interface InboundBatch {
  id: string;
  userId: string;
  userName: string;
  shipmentType?: InboundShipmentType;
  loadContents?: InboundLoadContents;
  /** Optional overview of products in this inbound batch (user-provided). */
  productNotes?: string;
  status: InboundBatchStatus;
  totalLines: number;
  pendingLines: number;
  approvedLines: number;
  rejectedLines: number;
  cancelledLines: number;
  addDate?: { seconds: number; nanoseconds: number } | string;
  requestedAt?: { seconds: number; nanoseconds: number } | string;
  requestedBy?: string;
  cancelledBy?: string;
  cancelledAt?: { seconds: number; nanoseconds: number } | string;
  cancellationReason?: string;
}

export interface InboundImportJob {
  id: string;
  userId: string;
  userName: string;
  batchId: string;
  shipmentType?: InboundShipmentType;
  loadContents?: InboundLoadContents;
  productNotes?: string;
  status: InboundImportJobStatus;
  totalRows: number;
  processedRows: number;
  failedRows?: number;
  totalChunks: number;
  processedChunks: number;
  cancelRequested?: boolean;
  errorMessage?: string;
  elapsedMs?: number;
  addDate?: { seconds: number; nanoseconds: number } | string;
  requestedAt?: { seconds: number; nanoseconds: number } | string;
  startedAt?: { seconds: number; nanoseconds: number } | string;
  completedAt?: { seconds: number; nanoseconds: number } | string;
  cancelledAt?: { seconds: number; nanoseconds: number } | string;
  lastProgressAt?: { seconds: number; nanoseconds: number } | string;
  requestedBy?: string;
}

/** Line item under a batch (`users/{uid}/inboundBatches/{batchId}/lines`). */
export interface InboundBatchLine {
  id: string;
  batchId: string;
  lineNumber: number;
  userId?: string;
  userName?: string;
  inventoryType: InventoryRequest["inventoryType"];
  productName: string;
  quantity: number;
  requestedQuantity?: number;
  receivedQuantity?: number;
  sku?: string;
  retailIdentifier?: string;
  expiryDate?: InventoryRequest["expiryDate"];
  unitLengthIn?: number;
  unitWidthIn?: number;
  unitHeightIn?: number;
  unitWeightLb?: number;
  productSubType?: InventoryRequest["productSubType"];
  productId?: string;
  productEntryMode?: InventoryRequest["productEntryMode"];
  color?: string;
  size?: string;
  variantLabel?: string;
  parentProductName?: string;
  containerSize?: ContainerSize;
  addDate?: InventoryRequest["addDate"];
  requestedAt?: InventoryRequest["requestedAt"];
  status: InventoryRequest["status"];
  remarks?: string;
  imageUrl?: string;
  imageUrls?: string[];
  trackingNumber?: string;
  carrier?: string;
  approvedBy?: string;
  approvedAt?: InventoryRequest["approvedAt"];
  rejectedBy?: string;
  rejectedAt?: InventoryRequest["rejectedAt"];
  rejectionReason?: string;
  rejectionEvidenceUrls?: string[];
  receivingDate?: InventoryRequest["receivingDate"];
  fulfillmentStatus?: InventoryRequest["fulfillmentStatus"];
  warehouseGoodReceivedQty?: number;
  warehouseDamagedReceivedQty?: number;
  /** Populated on approve — links to top-level request for warehouse/history. */
  inventoryRequestId?: string;
}

export interface InboundReceiveLog {
  id: string;
  inventoryId?: string | null;
  inventoryRequestId?: string | null;
  productName: string;
  sku?: string | null;
  eventType: "initial" | "restock";
  goodQty: number;
  damagedQty: number;
  goodQtyBefore?: number | null;
  goodQtyAfter?: number | null;
  damagedQtyBefore?: number | null;
  damagedQtyAfter?: number | null;
  remarks?: string | null;
  photoUrls?: string[];
  warehouseId?: string | null;
  cartonId?: string | null;
  cartonCode?: string | null;
  lineId?: string | null;
  binPath?: string | null;
  stagingArea?: string | null;
  operatorId?: string | null;
  operatorName?: string | null;
  putawayAt?: { seconds: number; nanoseconds: number } | string | Date;
  /** Idempotency key — `${warehouseId}_${cartonId}_${lineId}_${dest}`. */
  syncKey?: string | null;
}

/** Stock decrease audit trail (users/{uid}/inventoryChangeLogs) — outbound dispatch, etc. */
export interface InventoryChangeLog {
  id: string;
  inventoryId: string;
  productName: string;
  sku?: string | null;
  eventType:
    | "outbound_awaiting_ship"
    | "outbound_restored"
    | "outbound_line_restored"
    | "outbound_line_reserved"
    | "outbound_line_pack_updated"
    | "outbound_dispatch"
    | "outbound_shipped"
    | "admin_ship"
    | "edit"
    | "dispose"
    | "quarantine_hold"
    | "quarantine_release"
    | "quarantine_dispose"
    | "shopify_quick_fulfill"
    | "shopify_qf_product_correct_credit"
    | "shopify_qf_product_correct_debit"
    | "admin_shipped_correct_credit"
    | "admin_shipped_correct_debit"
    | "admin_shipped_line_removed"
    | "ebay_quick_fulfill"
    | "inventory_product_merge";
  qtyBefore: number;
  qtyAfter: number;
  qtyChange: number;
  /** Quarantine request that produced this stock change. */
  quarantineRequestId?: string | null;
  /** Display name for the By column (quarantine / admin overrides). */
  actedByName?: string | null;
  shipmentRequestId?: string | null;
  shippedId?: string | null;
  shopifyOrderId?: string | null;
  shopifyOrderName?: string | null;
  service?: string | null;
  shipTo?: string | null;
  details?: string | null;
  /** Boxes/packs on the outbound line (not units). */
  boxesShipped?: number | null;
  /** Pack size for the outbound line. */
  packOf?: number | null;
  /** FEFO/FIFO/manual lots consumed for this outbound change. */
  consumedExpiryBatches?: Array<{
    expiry: string;
    quantity: number;
    lot?: string | null;
    requestId?: string | null;
  }> | null;
  stockRotationPolicy?: string | null;
  lotAllocations?: Array<{
    expiry: string;
    quantity: number;
    lot?: string | null;
  }> | null;
  /** Set on inventory_product_merge — source inventory doc whose qty was absorbed. */
  sourceInventoryId?: string | null;
  sourceSku?: string | null;
  sourceProductName?: string | null;
  sourceQtyMerged?: number | null;
  at?: { seconds: number; nanoseconds: number } | string | Date;
}

/** One Shippo / carrier tracking_history event (inbound or outbound trail). */
export interface OutboundShipmentTrackingEvent {
  status?: string | null;
  statusLabel?: string | null;
  statusDetails?: string | null;
  statusDate?: string | null;
  location?: string | null;
}

/** Inbound shipment tracking (client → warehouse). Status refreshed every 3 hours via Shippo. */
export interface InboundTrackingEntry {
  id: string;
  trackingNumber: string;
  carrier?: string | null;
  addedAt?: { seconds: number; nanoseconds: number } | string | Date;
  addedBy?: string | null;
  lastStatus?: string | null;
  lastStatusLabel?: string | null;
  lastStatusDetails?: string | null;
  lastCheckedAt?: { seconds: number; nanoseconds: number } | string | Date;
  lastError?: string | null;
  /** Carrier event trail (newest first). Same shape as outbound. */
  trackingHistory?: OutboundShipmentTrackingEvent[];
}

/**
 * Units attributed to a carrier tracking after receive (partial / multi-tracking).
 * Cumulative on the request; evidence UI can edit the full list later.
 */
export interface InboundReceivedByTrackingEntry {
  trackingNumber: string;
  quantity: number;
  updatedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  updatedBy?: string | null;
}

/**
 * Client-facing outbound (shipped order) carrier tracking.
 * Seeded from warehouseCourierTracking / marketplace trackingNumber; refreshed on Shipped Orders page load.
 */
export interface OutboundShipmentTrackingEntry {
  id: string;
  trackingNumber: string;
  carrier?: string | null;
  addedAt?: { seconds: number; nanoseconds: number } | string | Date;
  addedBy?: string | null;
  lastStatus?: string | null;
  lastStatusLabel?: string | null;
  lastStatusDetails?: string | null;
  lastCheckedAt?: { seconds: number; nanoseconds: number } | string | Date;
  lastError?: string | null;
  /** Carrier event trail (newest first). */
  trackingHistory?: OutboundShipmentTrackingEvent[];
}

/** Optional label photo attached to an inbound/outbound tracker entry. */
export interface TrackerLabelPhoto {
  url: string;
  uploadedAt?: { seconds: number; nanoseconds: number } | string | Date;
  uploadedBy?: string | null;
  uploadedByName?: string | null;
}

/** Admin inbound parcel tracker (standalone scan list). Collection: inboundTracker. */
export interface InboundTrackerEntry {
  id: string;
  trackingNumber: string;
  carrier?: string | null;
  addedAt?: { seconds: number; nanoseconds: number } | string | Date;
  /** How the admin added this tracking (scan vs typed). */
  addedVia?: "scan" | "manual";
  addedBy?: string | null;
  addedByName?: string | null;
  /** Status captured when admin first scanned/added. */
  baselineStatus?: string | null;
  baselineStatusLabel?: string | null;
  lastStatus?: string | null;
  lastStatusLabel?: string | null;
  lastStatusDetails?: string | null;
  lastCheckedAt?: { seconds: number; nanoseconds: number } | string | Date;
  lastError?: string | null;
  isDelivered?: boolean;
  /** Stop Shippo polling after delivered. */
  isClosed?: boolean;
  /** Included in daily digest after first status change from baseline (once). */
  firstChangeNotifiedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  /** Included in daily digest when 48h pass with no change (once). */
  staleNotifiedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  /** Queued for next 7am digest — first status change detected. */
  pendingFirstChangeDigest?: boolean;
  pendingFirstChangeFromLabel?: string | null;
  pendingFirstChangeToLabel?: string | null;
  /** Optional label photos uploaded by admin after scanning. */
  labelPhotos?: TrackerLabelPhoto[];
}

/** Admin outbound parcel tracker (standalone scan list). Collection: outboundTracker. */
export interface OutboundTrackerEntry {
  id: string;
  trackingNumber: string;
  carrier?: string | null;
  addedAt?: { seconds: number; nanoseconds: number } | string | Date;
  /** How the admin added this tracking (scan vs typed). */
  addedVia?: "scan" | "manual";
  addedBy?: string | null;
  addedByName?: string | null;
  /** Status captured when admin first scanned/added. */
  baselineStatus?: string | null;
  baselineStatusLabel?: string | null;
  lastStatus?: string | null;
  lastStatusLabel?: string | null;
  lastStatusDetails?: string | null;
  lastCheckedAt?: { seconds: number; nanoseconds: number } | string | Date;
  lastError?: string | null;
  isDelivered?: boolean;
  /** Stop Shippo polling after delivered. */
  isClosed?: boolean;
  /** Included in daily digest after first status change from baseline (once). */
  firstChangeNotifiedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  /** Included in daily digest when 48h pass with no change (once). */
  staleNotifiedAt?: { seconds: number; nanoseconds: number } | string | Date | null;
  /** Queued for next 7am digest — first status change detected. */
  pendingFirstChangeDigest?: boolean;
  pendingFirstChangeFromLabel?: string | null;
  pendingFirstChangeToLabel?: string | null;
  /** Optional label photos uploaded by admin after scanning. */
  labelPhotos?: TrackerLabelPhoto[];
}

/** User outbound shipment request (stored under users/{uid}/shipmentRequests). */
export interface ShipmentRequest {
  id: string;
  date?: { seconds: number; nanoseconds: number } | string;
  requestedAt?: { seconds: number; nanoseconds: number } | string;
  status?: "pending" | "awaiting_label_upload" | "confirmed" | "rejected" | "cancelled";
  shipTo?: string;
  service?: string;
  productType?: string;
  remarks?: string;
  /** Client preference for outbound pack unit: box (carton) or pallet. */
  shipmentPreference?: "box" | "pallet";
  rejectionReason?: string;
  /** When true, one or more lines were created from a pending / not-yet-received inbound (pre outbound). */
  isPrepOutbound?: boolean;
  /** Linked inbound inventory request ids for pre outbound. */
  prepInboundRequestIds?: string[];
  shipments: Array<Record<string, unknown>>;
  confirmedAt?: { seconds: number; nanoseconds: number } | string;
  rejectedAt?: { seconds: number; nanoseconds: number } | string;
  cancelledAt?: { seconds: number; nanoseconds: number } | string;
  cancelledBy?: string;
  /** Required when the client cancels a pending outbound request. */
  cancellationReason?: string;
  /** Warehouse floor pick after admin confirms outbound. */
  warehousePickStatus?: "ready" | "picking" | "picked" | "skipped";
  warehousePickedAt?: { seconds: number; nanoseconds: number } | string;
  warehousePickedBy?: string | null;
  warehousePickSkippedAt?: { seconds: number; nanoseconds: number } | string;
  warehousePickSkippedBy?: string | null;
  warehousePickSkipReason?: string | null;
  warehouseId?: string | null;
  /** Warehouse floor pack after pick. */
  warehousePackStatus?: "pending" | "packing" | "ready_to_dispatch";
  warehousePackVerifiedKeys?: string[];
  warehouseReadyToDispatchAt?: { seconds: number; nanoseconds: number } | string;
  warehousePackedBy?: string | null;
  /** Courier label tracking scanned at pack bench before ready to dispatch. */
  warehouseCourierTracking?: string | null;
  /** Admin shipped from client inventory without warehouse pick/pack. */
  warehouseAdminInventoryOnlyFulfillment?: boolean;
  /** Live carrier status trail for client Shipped Orders (Shippo). */
  outboundTrackings?: OutboundShipmentTrackingEntry[];
  warehousePackCourierVerifiedAt?: { seconds: number; nanoseconds: number } | string;
  /** Dispatch handoff after carrier pickup scan. */
  warehouseDispatchStatus?: "ready" | "dispatched";
  /** True while leftover held lines remain after a partial dispatch. */
  outboundPartialOpen?: boolean;
  /** 1-based fulfillment wave; increments after each partial dispatch. */
  outboundFulfillmentWave?: number;
  warehouseDispatchedAt?: { seconds: number; nanoseconds: number } | string;
  warehouseDispatchedBy?: string | null;
  /** Set when dispatch creates the client `shipped` record and inventory sync. */
  warehouseDispatchedClientSyncAt?: { seconds: number; nanoseconds: number } | string;
  /**
   * Outbound invoice workflow after full dispatch.
   * `pending` = Create Invoice / CRM services available;
   * `invoiced` = PrepCorex invoice created;
   * `crm_draft` = lines appended to CRM consolidated draft.
   */
  invoiceStatus?: "pending" | "invoiced" | "crm_draft";
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  invoicedAt?: { seconds: number; nanoseconds: number } | string;
  /** Linked CRM `external_invoices` draft when using consolidated CRM billing. */
  crmExternalInvoiceId?: string | null;
  /**
   * When client sellable inventory was decremented.
   * - create: reserved when the outbound request was submitted (default for new requests)
   * - dispatch: legacy — deducted only when warehouse dispatches
   * - confirm: legacy confirm-time deduct
   */
  clientInventoryDeductionTiming?: "create" | "confirm" | "dispatch";
  clientInventoryDeductedAt?: { seconds: number; nanoseconds: number } | string;
  adminCustomProductPricing?: Record<number, { unitPrice: number; packOf: number; packOfPrice: number }>;
  /** Dispatch QC — package / carton / pallet condition before handoff. */
  warehouseQcUnitType?: "package" | "carton" | "pallet" | null;
  warehouseQcCondition?: "good" | "not_good" | null;
  warehouseQcRemarks?: string | null;
  warehouseQcPassedAt?: { seconds: number; nanoseconds: number } | string;
  warehouseQcPassedBy?: string | null;
  warehouseQcFailedAt?: { seconds: number; nanoseconds: number } | string;
  warehouseQcFailedBy?: string | null;
  /** Lines removed at ready-to-dispatch — restored if dispatch QC fails. */
  warehousePackStockSnapshot?: Array<{
    cartonId: string;
    cartonCode: string;
    removedLines: Array<Record<string, unknown>>;
  }>;
  /** Fulfilled from a held cross-dock unit — no client inventory deduction. */
  crossdockFulfillment?: boolean;
  crossdockLinkedUnitId?: string | null;
  crossdockLinkedUnitKind?: "carton" | "pallet" | null;
  crossdockLinkedUnitCode?: string | null;
  labelUrl?: string;
  labelUploadedAt?: { seconds: number; nanoseconds: number } | string;
  /** New FBA/WFS/TFS requests — label after warehouse posts master case details. */
  fbaLabelWorkflow?: boolean;
  fbaPackPhase?: FbaPackPhase | null;
  /** SPD = master cases / small parcel; LTL = pallet(s). */
  fbaShipMode?: FbaShipMode | null;
  fbaMasterCases?: FbaMasterCase[];
  fbaPallets?: FbaPalletPack[];
  fbaMasterCaseCompletedAt?: { seconds: number; nanoseconds: number } | string;
  fbaMasterCaseCompletedBy?: string | null;
  fbaLabelReadyAt?: { seconds: number; nanoseconds: number } | string;
  fbaLabelUploadedBy?: "client" | "warehouse";
  fbaClientLabelUploadedAt?: { seconds: number; nanoseconds: number } | string;
  fbaWarehouseLabelUploadedAt?: { seconds: number; nanoseconds: number } | string;
  fbaWarehouseLabelUploadedBy?: string | null;
  /** Ops will purchase/apply courier label — pack may finish without client upload. */
  fbaWarehouseBuysLabel?: boolean;
  fbaWarehouseBuysLabelAt?: { seconds: number; nanoseconds: number } | string;
  fbaWarehouseBuysLabelBy?: string | null;
}

export type FbaWeightUnit = "lb" | "kg";
export type FbaDimensionUnit = "in" | "cm";
export type FbaPackPhase = "awaiting_label" | "awaiting_courier";
/** Warehouse pack ship mode for FBA label workflow. */
export type FbaShipMode = "spd" | "ltl";

export interface FbaMasterCase {
  id: string;
  caseNumber: number;
  weight: number;
  weightUnit: FbaWeightUnit;
  length: number;
  width: number;
  height: number;
  dimensionUnit: FbaDimensionUnit;
  notes?: string;
}

/** Boxes that share the same size/weight on an LTL pallet. */
export interface FbaBoxSizeGroup {
  id: string;
  boxCount: number;
  weight: number;
  weightUnit: FbaWeightUnit;
  length: number;
  width: number;
  height: number;
  dimensionUnit: FbaDimensionUnit;
}

export interface FbaPalletPack {
  id: string;
  palletNumber: number;
  /** Expected total boxes on this pallet (groups must sum to this). */
  boxCount: number;
  allBoxesSameSize: boolean;
  boxGroups: FbaBoxSizeGroup[];
  /** Empty pallet / pallet tare weight (default 50 lb). */
  palletTareWeight: number;
  weightUnit: FbaWeightUnit;
  /** Sum of (box weight × count) across groups. */
  boxesWeight: number;
  /** palletTareWeight + boxesWeight */
  totalWeight: number;
  notes?: string;
}

export interface ShipmentProductItem {
  productId?: string;
  productName: string;
  boxesShipped: number;
  shippedQty: number;
  packOf: number;
  unitPrice?: number;
  remainingQty?: number;
  /** Warehouse inventory SKU at ship time. */
  sku?: string | null;
  /** Warehouse retail / FNSKU-style identifier at ship time. */
  retailIdentifier?: string | null;
  /** Shopify order line title when fulfilled via Quick Fulfill. */
  shopifyLineTitle?: string | null;
  /** Shopify order line SKU when fulfilled via Quick Fulfill. */
  shopifyLineSku?: string | null;
  /** Original Shopify order line qty (listing qty), when known. */
  shopifyOrderQty?: number | null;
}

/** Snapshot of original Shopify order lines at quick-fulfill time. */
export type ShopifyShippedOrderLine = {
  id: string;
  title: string;
  sku?: string | null;
  quantity: number;
};

export interface LabelProductDetail {
  name: string;
  productId?: string;
  shippedUnits?: number;
  packOf?: number;
  quantity?: number; // total units (shippedUnits * packOf)
}

export interface ShippedItem {
  id: string;
  productName?: string;
  date: {
    seconds: number;
    nanoseconds: number;
  } | string;
  createdAt?: {
    seconds: number;
    nanoseconds: number;
  } | string;
  shippedQty?: number;
  boxesShipped?: number;
  unitsForPricing?: number;
  remainingQty?: number;
  packOf?: number;
  unitPrice?: number;
  packOfPrice?: number;
  shipTo: string;
  remarks?: string;
  items?: ShipmentProductItem[];
  totalBoxes?: number;
  totalUnits?: number;
  totalSkus?: number;

  // Optional fields stored by newer shipment flows (admin side can show richer detail)
  service?: string;
  shipmentType?: string;
  /** Client preference for outbound pack unit: box (carton) or pallet. */
  shipmentPreference?: "box" | "pallet";
  palletSubType?: string;
  productType?: string;
  customDimensions?: string;
  customProductPricing?: any;
  additionalServices?: {
    bubbleWrapFeet?: number;
    stickerRemovalItems?: number;
    warningLabels?: number;
    pricePerFoot?: number;
    pricePerItem?: number;
    pricePerLabel?: number;
    total?: number;
    extraServiceQuantities?: Record<string, number>;
    extraServiceUnitPrices?: Record<string, number>;
  };
  /** Origin channel for this shipped entry (e.g. Shopify quick fulfill). */
  source?: "shopify" | string;
  shopifyOrderId?: string;
  shopifyOrderName?: string;
  shopifyShop?: string;
  /** Original Shopify order lines (listing qty) for Shipment details. */
  shopifyOrderLines?: ShopifyShippedOrderLine[];
  trackingNumber?: string;
  trackingCompany?: string;
  /** Live carrier status trail for client Shipped Orders (Shippo). */
  outboundTrackings?: OutboundShipmentTrackingEntry[];
  quickFulfill?: boolean;
  /** PrepCorex Buy Labels charge (USD) recorded on Shopify quick fulfill. */
  labelPrice?: number | null;
  labelPurchaseId?: string | null;
  /** Linked outbound request when created from warehouse dispatch. */
  shipmentRequestId?: string;
  /**
   * Invoice workflow after outbound dispatch or marketplace quick fulfill.
   * `pending` = Create Invoice / CRM services available;
   * `invoiced` = PrepCorex invoice created;
   * `crm_draft` = lines appended to CRM consolidated draft.
   */
  invoiceStatus?: "pending" | "invoiced" | "crm_draft";
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  invoicedAt?: { seconds: number; nanoseconds: number } | string;
  /** Linked CRM `external_invoices` draft when using consolidated CRM billing. */
  crmExternalInvoiceId?: string | null;
}

export interface RestockHistory {
  id: string;
  /** Inventory document id when known — used to correct the right SKU. */
  productId?: string;
  productName: string;
  previousQuantity: number;
  restockedQuantity: number;
  newQuantity: number;
  restockedBy: string; // Admin name who restocked
  restockedAt: {
    seconds: number;
    nanoseconds: number;
  } | string;
  /** Optional admin remarks captured at restock time. Visible to user. */
  remarks?: string;
  /** Optional photos uploaded by admin during restock (e.g. carton/dock photos). Visible to user. */
  imageUrls?: string[];
  /** Optional lot expiry (YYYY-MM-DD) when admin restocked with FEFO dating. */
  expiryDate?: string | null;
  /** Set when an admin corrects this row in place (no new history entry). */
  correctedAt?: {
    seconds: number;
    nanoseconds: number;
  } | string | Date;
  correctedBy?: string;
}

export interface RecycledShippedItem {
  id: string;
  productName?: string;
  date: {
    seconds: number;
    nanoseconds: number;
  } | string;
  shippedQty?: number;
  remainingQty?: number;
  packOf?: number;
  shipTo: string;
  remarks?: string;
  recycledAt: {
    seconds: number;
    nanoseconds: number;
  } | string;
  recycledBy: string; // Admin name who recycled
  items?: ShipmentProductItem[];
  totalBoxes?: number;
  totalUnits?: number;
  totalSkus?: number;
}

/** Shopify order synced via webhook; stored in users/{uid}/shopifyOrders/{orderId}. */
export interface ShopifyOrder {
  id: string; // Shopify order id
  order_number: number;
  name?: string; // e.g. "#1001"
  shop: string;
  email?: string;
  financial_status?: string;
  fulfillment_status?: string | null;
  created_at?: string;
  updated_at?: string;
  line_items?: Array<{
    title?: string;
    quantity?: number;
    sku?: string;
    variant_id?: number;
    id?: number;
  }>;
  shipping_address?: {
    first_name?: string;
    last_name?: string;
    address1?: string;
    city?: string;
    province?: string;
    country?: string;
    zip?: string;
    phone?: string;
  };
  billing_address?: Record<string, unknown>;
  customer?: { email?: string; first_name?: string; last_name?: string };
  note?: string;
}

export interface RecycledRestockHistory {
  id: string;
  productName: string;
  previousQuantity: number;
  restockedQuantity: number;
  newQuantity: number;
  restockedBy: string;
  restockedAt: {
    seconds: number;
    nanoseconds: number;
  } | string;
  recycledAt: {
    seconds: number;
    nanoseconds: number;
  } | string;
  recycledBy: string; // Admin name who recycled
}

export interface RecycledInventoryItem {
  id: string;
  productName: string;
  quantity: number;
  dateAdded: {
    seconds: number;
    nanoseconds: number;
  } | string;
  status: 'In Stock' | 'Out of Stock';
  recycledAt: {
    seconds: number;
    nanoseconds: number;
  } | string;
  recycledBy: string; // Admin name who recycled
  remarks?: string; // Reason for recycling
}

/** Product return request (stored under users/{uid}/productReturns). */
export type ReturnArrivalUnitType = "carton" | "pallet" | "package";

/** arrived = logged at dock; opened = inspection started; received = good/bad counted */
export type ReturnArrivalStatus = "arrived" | "opened" | "received";

/** Physical unit logged against a return tracking number (admin workflow v2). */
export interface ReturnArrival {
  id: string;
  trackingNumber: string;
  unitType: ReturnArrivalUnitType;
  status: ReturnArrivalStatus;
  arrivedAt?: { seconds: number; nanoseconds: number } | string;
  arrivedBy?: string;
  openedAt?: { seconds: number; nanoseconds: number } | string;
  openedBy?: string;
  receivedAt?: { seconds: number; nanoseconds: number } | string;
  receivedBy?: string;
  goodQty?: number;
  damagedQty?: number;
  notes?: string;
  receivePhotoUrls?: string[];
  videoUrls?: string[];
  /** Google Drive clips stored as warehouse camera sessions. */
  videoSessionIds?: string[];
}

export interface ProductReturn {
  id?: string;
  userId?: string;
  type: "existing" | "new";
  returnType?: string;
  productId?: string;
  productName?: string;
  sku?: string;
  newProductName?: string;
  newProductSku?: string;
  requestedQuantity: number;
  receivedQuantity: number;
  /** Sum of good qty from opened arrivals (mirrors receivedQuantity when using arrival workflow). */
  receivedGoodQuantity?: number;
  /** Sum of damaged qty from opened arrivals (not sellable — same rules as inbound). */
  receivedDamagedQuantity?: number;
  /** Dock arrivals before open receive (admin workflow v2). */
  returnArrivals?: ReturnArrival[];
  /** Bin assigned on close for good stock credited to inventory. */
  closeGoodBinPath?: string;
  /** Bin for damaged stock on close (when damaged qty > 0). */
  closeDamagedBinPath?: string;
  closeWarehouseId?: string;
  closeLot?: string;
  closeExpiry?: string;
  /** Units already shipped back out from this return. */
  shippedQuantity?: number;
  /** Units already credited to client inventory (putaway / QC restock). */
  inventoryCreditedQuantity?: number;
  status: "pending" | "approved" | "in_progress" | "closed" | "cancelled";
  /** open | closed | ready_to_close — warehouse ops fulfillment. */
  fulfillmentStatus?: string;
  /** e.g. warehouse_ops_walk_in */
  source?: string;
  createdAt?: { seconds: number; nanoseconds: number } | string;
  updatedAt?: { seconds: number; nanoseconds: number } | string;
  userRemarks?: string;
  adminRemarks?: string;
  /** Optional product photo submitted with the return request. */
  imageUrl?: string;
  imageUrls?: string[];
  rejectReason?: string;
  additionalServices?: Record<string, unknown>;
  returnFee?: number;
  packingFee?: number;
  boxQuantity?: number;
  boxPricePerUnit?: number;
  palletFee?: number;
  palletQuantity?: number;
  palletPricePerUnit?: number;
  shippingFee?: number;
  pricing?: Record<string, unknown>;
  invoiceId?: string;
  invoiceNumber?: string;
  approvedBy?: string;
  approvedAt?: { seconds: number; nanoseconds: number } | string;
  closedAt?: { seconds: number; nanoseconds: number } | string;
  closedBy?: string;
  receivingLog?: Array<Record<string, unknown>>;
  shippingLog?: Array<Record<string, unknown>>;
  shipments?: Array<Record<string, unknown>>;
  quantityUpdates?: Array<Record<string, unknown>>;
  /** Carrier tracking while return shipment is in transit to warehouse. */
  returnTrackings?: InboundTrackingEntry[];
  /** Calendar expiry YYYY-MM-DD when submitted with the return. */
  expiryDate?: string | null;
  /** All dock photos from partial receives — also copied to inventory remarks on putaway. */
  receivePhotoUrls?: string[];
}

/** User-initiated dispose request (user selects product, quantity, reason; admin approves or rejects). */
export interface DisposeRequest {
  id?: string;
  productId: string;
  productName: string;
  quantity: number;
  reason: string;
  status: "pending" | "approved" | "rejected";
  requestedAt?: { seconds: number; nanoseconds: number } | string;
  approvedBy?: string;
  approvedAt?: { seconds: number; nanoseconds: number } | string;
  rejectedBy?: string;
  rejectedAt?: { seconds: number; nanoseconds: number } | string;
  adminFeedback?: string;
  /** When created from a CSV bulk dispose batch. */
  batchId?: string;
  batchLineId?: string;
}

export type DisposeInventoryStockStatus = "In Stock" | "Low Stock" | "Expired";

export type DisposeBatchStatus = "pending" | "partial" | "completed" | "cancelled";

/** Parent doc for a multi-line dispose CSV submission (`users/{uid}/disposeBatches`). */
export interface DisposeBatch {
  id: string;
  userId: string;
  userName: string;
  reason: string;
  status: DisposeBatchStatus;
  totalLines: number;
  pendingLines: number;
  approvedLines: number;
  rejectedLines: number;
  requestedAt?: { seconds: number; nanoseconds: number } | string;
  requestedBy?: string;
}

/** Line item under a dispose batch (`users/{uid}/disposeBatches/{batchId}/lines`). */
export interface DisposeBatchLine {
  id: string;
  batchId: string;
  lineNumber: number;
  productId: string;
  productName: string;
  sku?: string;
  currentQuantity: number;
  stockStatus: DisposeInventoryStockStatus;
  expiryDate?: InventoryItem["expiryDate"];
  quantity: number;
  reason?: string;
  status: "pending" | "approved" | "rejected";
  approvedBy?: string;
  approvedAt?: { seconds: number; nanoseconds: number } | string;
  rejectedBy?: string;
  rejectedAt?: { seconds: number; nanoseconds: number } | string;
  adminFeedback?: string;
  requestedAt?: { seconds: number; nanoseconds: number } | string;
}

/** One selected variant – PrepCorex will only fulfill orders containing these. */
export interface ShopifySelectedVariant {
  variantId: string;
  productId: string;
  title: string;
  sku?: string;
}

/** One connected Shopify store for a user (multiple allowed per user). */
export interface ShopifyConnection {
  id?: string;
  shop: string; // e.g. mystore.myshopify.com
  shopName?: string; // Display name
  accessToken: string;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  /** Variants the user selected for PrepCorex to fulfill (orders with these only). */
  selectedVariants?: ShopifySelectedVariant[];
}

/** One selected TikTok SKU for PrepCorex fulfillment / inventory. */
export interface TikTokSelectedProduct {
  productId: string;
  skuId: string;
  title: string;
  sku?: string;
}

/** One Amazon seller listing selected for PrepCorex inventory / order sync. */
export interface AmazonSelectedListing {
  /** Stable key: `{marketplaceId}_{sellerSku}` */
  id: string;
  sellerSku: string;
  marketplaceId: string;
  asin?: string;
  title: string;
  sku?: string;
  status?: string;
  quantity?: number;
  fulfillmentChannel?: string;
}

/** One connected TikTok Shop for a user. */
export interface TikTokConnection {
  id?: string;
  shopId: string;
  shopName?: string;
  shopCipher?: string | null;
  region?: string | null;
  accessToken: string;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  selectedProducts?: TikTokSelectedProduct[];
}

/** One selected Etsy listing (productId = listing_id; skuId = listing or offering key). */
export interface EtsySelectedProduct {
  productId: string;
  skuId: string;
  title: string;
  sku?: string;
}

/** One connected Etsy shop for a user. */
export interface EtsyConnection {
  id?: string;
  shopId: string;
  shopName?: string;
  etsyUserId?: string | number | null;
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: number | null;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  selectedProducts?: EtsySelectedProduct[];
}

/** Client ShipStation account connected via API Key + Secret. */
export interface ShipStationConnection {
  id?: string;
  accountLabel?: string;
  apiKey: string;
  apiSecret: string;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  lastSyncedAt?: { seconds: number; nanoseconds: number } | string | null;
  lastSyncOrderCount?: number | null;
  lastSyncLabeledCount?: number | null;
}

export interface DeleteLog {
  id: string;
  productName: string;
  quantity: number;
  dateAdded: {
    seconds: number;
    nanoseconds: number;
  } | string;
  status: 'In Stock' | 'Out of Stock';
  deletedAt: {
    seconds: number;
    nanoseconds: number;
  } | string;
  deletedBy: string; // Admin name who deleted
  reason: string; // Reason for deletion
  /** Set when the deletion came from an approved delete request. */
  requestId?: string;
  requestedByName?: string;
}

export type DeleteRequestStatus = "pending" | "approved" | "rejected" | "cancelled";

/**
 * User-initiated request to permanently delete an inventory entry
 * (`users/{uid}/deleteRequests`). Admin approval performs the delete and
 * writes the matching `deleteLogs` audit row.
 */
export interface DeleteRequest {
  id: string;
  productId: string;
  productName: string;
  sku?: string;
  /** Snapshot at request time — the live item may change before approval. */
  quantity: number;
  dateAdded?: { seconds: number; nanoseconds: number } | string | null;
  stockStatus: "In Stock" | "Out of Stock";
  reason: string;
  status: DeleteRequestStatus;
  requestedAt?: { seconds: number; nanoseconds: number } | string;
  requestedBy?: string;
  requestedByName?: string;
  /** True when an admin raised this request for the client. */
  onBehalf?: boolean;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: { seconds: number; nanoseconds: number } | string;
  rejectedBy?: string;
  rejectedByName?: string;
  rejectedAt?: { seconds: number; nanoseconds: number } | string;
  cancelledAt?: { seconds: number; nanoseconds: number } | string;
  adminFeedback?: string;
  /** Audit row written when the request was approved. */
  deleteLogId?: string;
}

/**
 * What a quarantine request asks the floor to do.
 * - `quarantine`: move sellable stock into a quarantine bin/area (good → damaged)
 * - `release`: bring quarantined stock back into normal storage (damaged → good)
 * - `dispose`: scrap quarantined stock (writes the client's recycledInventory row)
 */
export type QuarantineRequestKind = "quarantine" | "release" | "dispose";

export type QuarantineRequestStatus =
  | "pending"
  | "approved"
  | "completed"
  | "rejected"
  | "cancelled";

/** One physical source the operator pulled units from when completing the request. */
export interface QuarantineRequestPick {
  cartonId: string;
  cartonCode: string;
  lineId: string;
  locationLabel: string;
  quantity: number;
}

/**
 * Client-initiated (or admin-on-behalf) quarantine workflow request — top-level
 * `quarantineRequests` so warehouse ops can see every client's queue without a
 * collection-group read. Admin approves; warehouse ops performs the physical
 * move and completes it.
 */
export interface QuarantineRequest {
  id: string;
  kind: QuarantineRequestKind;
  /** Owning client uid — also the security-rule read key. */
  userId: string;
  userName: string;
  /** `users/{userId}/inventory` doc id. */
  productId: string;
  productName: string;
  sku: string;
  /** Units requested. Snapshot at request time; the floor may complete fewer. */
  quantity: number;
  /**
   * Optional per-lot breakdown when the product has multiple expiry batches.
   * Sum should equal `quantity`. Used so expired lots can be quarantined without
   * locking the whole SKU, and so outbound can hide those units immediately.
   */
  lotAllocations?: Array<{
    expiry: string;
    quantity: number;
    lot?: string | null;
  }> | null;
  reason: string;
  notes?: string | null;
  status: QuarantineRequestStatus;

  requestedAt?: { seconds: number; nanoseconds: number } | string;
  requestedBy?: string;
  requestedByName?: string;
  /** True when an admin raised this request for the client. */
  onBehalf?: boolean;

  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: { seconds: number; nanoseconds: number } | string;
  /**
   * Set when client sellable qty / expiry lots were moved onto quarantine ledgers
   * (on approve for move-to-quarantine). Warehouse complete must not double-apply.
   */
  clientInventoryAdjustedAt?: { seconds: number; nanoseconds: number } | string | null;
  rejectedBy?: string;
  rejectedByName?: string;
  rejectedAt?: { seconds: number; nanoseconds: number } | string;
  cancelledAt?: { seconds: number; nanoseconds: number } | string;
  adminFeedback?: string;

  completedBy?: string;
  completedByName?: string;
  completedAt?: { seconds: number; nanoseconds: number } | string;
  /** Units actually moved — may be less than `quantity` on a short pick. */
  completedQty?: number;
  /**
   * True when an admin marked the request completed from the admin UI
   * without a warehouse carton pick / putaway (ledger-only close).
   */
  adminCompletedWithoutWarehouseOps?: boolean;
  /** Warehouse the operator completed it from. */
  warehouseId?: string | null;
  warehouseCode?: string | null;
  /** Destination the stock landed in (bin when the zone has bins, else area). */
  destBinId?: string | null;
  destBinPath?: string | null;
  destAreaCode?: string | null;
  /** Where the operator pulled the units from. */
  picks?: QuarantineRequestPick[];
}

export interface EditLog {
  id: string;
  productName: string;
  previousProductName?: string; // In case product name was changed
  previousQuantity: number;
  newQuantity: number;
  previousStatus: 'In Stock' | 'Out of Stock';
  newStatus: 'In Stock' | 'Out of Stock';
  dateAdded: {
    seconds: number;
    nanoseconds: number;
  } | string;
  editedAt: {
    seconds: number;
    nanoseconds: number;
  } | string;
  editedBy: string; // Admin name who edited
  reason: string; // Reason for editing
}

export interface InvoiceAdditionalCharge {
  id: string;
  name: string;
  amount: number;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  date: string;
  orderNumber: string;
  soldTo: {
    name: string;
    email: string;
    phone?: string;
    address?: string;
  };
  fbm: string;
  items: Array<{
    quantity: number;
    productName: string;
    shipDate?: string;
    packaging: string;
    shipTo: string;
    unitPrice: number;
    amount: number;
    shipmentId?: string; // Track which shipment this item came from
  }>;
  subtotal: number;
  grandTotal: number;
  status: 'pending' | 'paid';
  createdAt: {
    seconds: number;
    nanoseconds: number;
  } | string;
  userId: string;
  autoGenerated?: boolean;
  autoGeneratedForDate?: string;
  autoGeneratedAt?: {
    seconds: number;
    nanoseconds: number;
  } | string;
  range?: {
    from: {
      seconds: number;
      nanoseconds: number;
    } | string;
    to: {
      seconds: number;
      nanoseconds: number;
    } | string;
  };
  /** Admin-added custom charges on pending invoices (service name + flat amount). */
  adminAdditionalCharges?: InvoiceAdditionalCharge[];
  // Optional newer fields (auto-generated invoices, discounts, additional services, container handling, etc.)
  additionalServices?: {
    bubbleWrapFeet?: number;
    stickerRemovalItems?: number;
    warningLabels?: number;
    pricePerFoot?: number;
    pricePerItem?: number;
    pricePerLabel?: number;
    total?: number;
  };
  grossTotal?: number;
  discountType?: "amount" | "percent";
  discountValue?: number;
  discountAmount?: number;
  lateFeeAmount?: number;
  lateFeeReason?: string;
  /** Payment due date (YYYY-MM-DD, America/New_York). */
  dueDate?: string;
  invoiceCreatedEmailSentAt?: { seconds: number; nanoseconds: number } | string;
  reminderPenultimateEmailSentAt?: { seconds: number; nanoseconds: number } | string;
  reminderDueDayEmailSentAt?: { seconds: number; nanoseconds: number } | string;
  lateFeeEmailSentAt?: { seconds: number; nanoseconds: number } | string;
  type?: string;
  isContainerHandling?: boolean;
  updatedAt?: { seconds: number; nanoseconds: number } | string;
}

/** Ledger entry when admin applies a discount to an invoice. */
export interface DiscountTrailEntry {
  id: string;
  userId?: string;
  userName?: string;
  invoiceId: string;
  invoiceNumber: string;
  discountType: "amount" | "percent";
  discountValue: number;
  discountAmount: number;
  grossTotal?: number;
  grandTotalAfter?: number;
  invoiceStatus?: "pending" | "paid" | string;
  appliedAt?: { seconds: number; nanoseconds: number } | string;
  appliedBy?: string | null;
  appliedByName?: string | null;
  /** Present when merged from invoice history without a stored trail doc. */
  source?: "invoice_backfill";
}

export interface UploadedPDF {
  id: string;
  fileName: string;
  storagePath: string; // Full path in Firebase Storage
  downloadURL: string; // Download URL from Firebase Storage
  size: number; // File size in bytes
  uploadedAt: {
    seconds: number;
    nanoseconds: number;
  } | string;
  uploadedBy: string; // User ID
  uploadedByName: string; // User name (client name)
  year: string; // e.g., "2024"
  month: string; // e.g., "January" or "01"
  date: string; // e.g., "2024-01-15"
  labelProducts?: LabelProductDetail[];
  status?: "pending" | "complete"; // Label processing status
}

export type AffiliateTierName = "Bronze" | "Silver" | "Gold";

export type AffiliateAuditEventType =
  | "commission_created"
  | "commission_paid"
  | "agent_approved"
  | "agent_rejected"
  | "agent_deleted"
  | "agent_restored"
  | "client_referred"
  | "tier_snapshot";

export interface AffiliateAuditEvent {
  id: string;
  agentId: string;
  agentName?: string | null;
  type: AffiliateAuditEventType;
  action?: string | null;
  description?: string | null;
  occurredAt: string;
  performedByUid?: string | null;
  performedByName?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface Commission {
  id: string;
  agentId: string; // Commission agent's user ID
  agentName: string;
  invoiceId: string;
  invoiceNumber: string;
  clientId: string; // Client's user ID
  clientName: string;
  invoiceAmount: number;
  commissionAmount: number;
  commissionRate?: number; // Tier rate % at time of creation (5, 7, or 8)
  tier?: AffiliateTierName; // Agent tier at time of creation
  status: "pending" | "paid";
  createdAt: Date | {
    seconds: number;
    nanoseconds: number;
  } | string;
  paidAt?: Date | {
    seconds: number;
    nanoseconds: number;
  } | string;
  paidBy?: string; // Admin user ID who marked as paid
}

export interface AuthContextType {
  user: FirebaseUser | null;
  userProfile: UserProfile | null;
  loading: boolean;
  signOut: () => Promise<void>;
  /** Real Firebase Auth uid. Differs from `user.uid` for delegated client logins and View-as. */
  actorUid?: string | null;
}

// Stripe & Shippo Integration Types
export interface ShippingAddress {
  name: string;
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  phone?: string;
  email?: string;
}

export interface ParcelDetails {
  length: number;
  width: number;
  height: number;
  weight: number;
  weightUnit: 'lb' | 'oz' | 'kg' | 'g';
  distanceUnit: 'in' | 'ft' | 'cm' | 'm';
}

export interface ShippingRate {
  object_id: string;
  amount: string;
  currency: string;
  provider: string;
  servicelevel: {
    name: string;
    token: string;
  };
  estimated_days?: number;
  deliveryEstimate?: string;
  serviceDescription?: string;
  shipment?: string; // Shipment ID from Shippo
  originalAmount?: string;
  labelProvider?: "shippo" | "shipbest";
  logisticsProductId?: number;
  logisticsProductCode?: string;
}

export interface LabelPurchase {
  id: string;
  userId: string;
  purchasedBy: string;
  fromAddress: ShippingAddress;
  toAddress: ShippingAddress;
  parcel: ParcelDetails;
  /** Optional note / reference (Shippo label refs + ShipBest remark). */
  labelNote?: string | null;
  /** Inventory products packed into this label, saved so Purchased Labels can copy them back. */
  packageProducts?: Array<{
    id: string;
    productName: string;
    sku?: string;
    quantity: number;
  }>;
  /** Client inventory owner used when products were selected for this label. */
  packageOwnerUserId?: string | null;
  selectedRate: {
    objectId: string;
    amount: string;
    currency: string;
    provider: string;
    serviceLevel: string;
    shipmentId?: string;
    labelProvider?: "shippo" | "shipbest";
    logisticsProductId?: number;
    logisticsProductCode?: string;
    originalAmount?: string;
  };
  stripePaymentIntentId: string;
  /** How the label was paid. Defaults to stripe when omitted. */
  paymentMethod?: "stripe" | "wallet";
  stripeChargeId?: string;
  /** Stripe payment method id used for this card charge (pm_…). */
  stripePaymentMethodId?: string | null;
  /** Card brand from Stripe (visa, mastercard, amex, …). */
  cardBrand?: string | null;
  /** Last 4 digits of the card charged. */
  cardLast4?: string | null;
  paymentStatus: 'pending' | 'succeeded' | 'failed' | 'canceled';
  paymentAmount: number;
  paymentCurrency: string;
  status: 'payment_pending' | 'payment_succeeded' | 'label_purchased' | 'label_failed' | 'completed';
  labelProvider?: "shippo" | "shipbest";
  shippoTransactionId?: string;
  shipbestOrderNo?: string;
  shipbestCustomNo?: string;
  trackingNumber?: string;
  labelUrl?: string;
  errorMessage?: string;
  createdAt: any;
  paymentCompletedAt?: Date;
  labelPurchasedAt?: Date;
  shippedItemId?: string;
  /** User/admin refund workflow for this purchase. */
  refundStatus?: "none" | "requested" | "refunded" | "rejected";
  refundRequestId?: string | null;
  /** How the refund was issued (admin approval or automatic wallet credit on failure). */
  refundMethod?: "stripe" | "wallet" | null;
  /** True when wallet spend was auto-credited back after label creation failed. */
  autoRefundedOnFailure?: boolean;
  /** Set when admin declines a refund request. */
  refundRejectionReason?: string | null;
  stripeRefundId?: string | null;
  refundedAt?: any;
}

export type LabelRefundRequestStatus = "pending" | "approved" | "rejected" | "cancelled";

/** Client-requested Stripe refund for a purchased shipping label (admin reviews). */
export interface LabelRefundRequest {
  id: string;
  userId: string;
  userName: string;
  labelPurchaseId: string;
  reason: string;
  status: LabelRefundRequestStatus;
  paymentAmount: number;
  paymentCurrency: string;
  stripePaymentIntentId: string;
  /** stripe card charge vs label wallet debit. */
  paymentMethod?: "stripe" | "wallet" | null;
  stripeChargeId?: string | null;
  trackingNumber?: string | null;
  labelUrl?: string | null;
  labelProvider?: string | null;
  carrierProvider?: string | null;
  serviceLevel?: string | null;
  /** Milliseconds epoch of when the label/payment completed (for age + 2h window). */
  labelGeneratedAtMs: number;
  /** Snapshot of purchase status at request time. */
  labelPurchaseStatus?: LabelPurchase["status"] | null;
  shippoTransactionId?: string | null;
  shipbestOrderNo?: string | null;
  shipbestCustomNo?: string | null;
  selectedRateAmount?: string | null;
  selectedRateCurrency?: string | null;
  /** Carrier/platform error message from the purchase, if any. */
  errorMessage?: string | null;
  /** Client says something went wrong on PrepCorex / our side. */
  platformIssueClaimed?: boolean;
  /** Server-derived: purchase failed with a platform-side error pattern. */
  platformIssueDetected?: boolean;
  /** Optional proof images uploaded by the client. */
  proofUrls?: string[];
  fromName?: string | null;
  toName?: string | null;
  toCity?: string | null;
  toCountry?: string | null;
  requestedAt: any;
  requestedBy: string;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: any;
  rejectionReason?: string | null;
  /** How the refund was issued after approval. */
  refundMethod?: "stripe" | "wallet" | null;
  stripeRefundId?: string | null;
  refundedAmount?: number | null;
}

// ——— Pricing (prep, storage, forwarding) ———

export type ServiceType = "FBA/WFS/TFS" | "DTC/FBM";
export const DTC_FBM_SERVICE: ServiceType = "DTC/FBM";

/** Legacy stored value before rename to DTC/FBM. */
export type LegacyFbmService = "FBM";

export function isDtcFbmService(service: string | undefined | null): boolean {
  return service === DTC_FBM_SERVICE || service === "FBM";
}

export function servicesMatch(
  a: string | undefined | null,
  b: string | undefined | null
): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return isDtcFbmService(a) && isDtcFbmService(b);
}

export function normalizeStoredServiceType(
  service: string | undefined | null
): ServiceType | null {
  const value = String(service || "").trim();
  if (value === "FBA/WFS/TFS" || value === "FBA" || value === "WFS" || value === "TFS") {
    return "FBA/WFS/TFS";
  }
  if (isDtcFbmService(value)) return DTC_FBM_SERVICE;
  return null;
}

export function formatServiceLabel(service: string | undefined | null): string {
  if (!service) return "N/A";
  if (service === "FBM") return DTC_FBM_SERVICE;
  return service;
}

/** Marketplace / quick-fulfill channel keys stored on shipped docs. */
const MARKETPLACE_CHANNEL_LABELS: Record<string, string> = {
  shopify: "Shopify",
  ebay: "eBay",
  amazon: "Amazon",
  tiktok: "TikTok",
  etsy: "Etsy",
  woocommerce: "WooCommerce",
  veeqo: "Veeqo",
  shipstation: "ShipStation",
};

export function formatMarketplaceChannelLabel(
  source: string | undefined | null
): string | null {
  const key = String(source || "")
    .trim()
    .toLowerCase();
  if (!key) return null;
  if (MARKETPLACE_CHANNEL_LABELS[key]) return MARKETPLACE_CHANNEL_LABELS[key];
  // Unknown marketplace-like source: title-case the raw value.
  if (/^[a-z0-9_-]+$/i.test(key) && key !== "manual" && key !== "warehouse") {
    return key.charAt(0).toUpperCase() + key.slice(1);
  }
  return null;
}

/**
 * Service label for lists/details. Marketplace quick-fulfill stays DTC/FBM for pricing,
 * but shows the channel so users don't need remarks: e.g. "DTC/FBM · Shopify".
 */
export function formatServiceLabelWithChannel(
  service: string | undefined | null,
  source?: string | null
): string {
  const base = formatServiceLabel(service);
  if (!isDtcFbmService(service)) return base;
  const channel = formatMarketplaceChannelLabel(source);
  if (!channel) return base;
  return `${base} · ${channel}`;
}

export type ShipmentPreference = "box" | "pallet";

/** Client preference for outbound pack unit: box (SPD) or pallet (LTL). */
export function formatShipmentPreferenceLabel(
  preference: ShipmentPreference | string | undefined | null
): string {
  if (preference === "box") return "SPD";
  if (preference === "pallet") return "LTL";
  if (!preference) return "Select";
  return String(preference);
}

export type PackageType = string;
export type QuantityRange = string;
/** FBA/DTC-FBM prep pricing uses Standard only; Custom may appear on legacy shipment rows. */
export type ProductType = "Standard" | "Large" | "Custom";
export type StorageType = "product_base" | "pallet_base";
export const CONTAINER_SIZE_OPTIONS = ["20 feet", "40 feet", "53 feet"] as const;
export type ContainerSize = (typeof CONTAINER_SIZE_OPTIONS)[number];

export interface UserPricing {
  id: string;
  userId?: string;
  service: ServiceType;
  package: PackageType;
  quantityRange: QuantityRange;
  productType: ProductType;
  rate: number;
  packOf: number;
  updatedAt?: unknown;
  createdAt?: unknown;
}

/**
 * Per-product prep unit rate overrides on a custom pricing profile.
 * Flat fbaRate/fbmRate apply to all volumes; otherwise fbaVolumeRates / fbmVolumeRates
 * by shipment line unit count; otherwise the profile volume-tier rates apply.
 */
export type FbaProductVolumeRange = "1-999" | "1000-2499" | "2500+";
export type FbmProductVolumeRange = "1-10" | "11-24" | "25-49" | "50+";

export interface UserProductPrepRate {
  id: string;
  productId: string;
  productName?: string;
  sku?: string;
  /** Flat unit rate for FBA/WFS/TFS (all volumes). Wins over volume tiers when set. */
  fbaRate?: number | null;
  /** Flat unit rate for DTC/FBM (all volumes). Wins over volume tiers when set. */
  fbmRate?: number | null;
  /** FBA per-volume unit rates when fbaRate is not set. */
  fbaVolumeRates?: Partial<Record<FbaProductVolumeRange, number>> | null;
  /** FBM per-volume unit rates when fbmRate is not set. */
  fbmVolumeRates?: Partial<Record<FbmProductVolumeRange, number>> | null;
  updatedAt?: unknown;
  createdAt?: unknown;
}

export interface UserStoragePricing {
  id: string;
  userId?: string;
  storageType: StorageType;
  /** Legacy flat rate — used as month1 fallback. */
  price: number;
  month1Rate?: number;
  month2to6Rate?: number;
  month6PlusRate?: number;
  palletCount?: number;
  updatedAt?: unknown;
  createdAt?: unknown;
}

/** Billable pallet footprint for a client (separate from physical putaway). */
export interface PalletStoragePosition {
  id: string;
  label: string;
  status: "active" | "closed";
  cycleId?: string;
  hasSpace?: boolean;
  /** Physical cartons currently on this billable pallet (max cartonCapacity). */
  cartonCount?: number;
  /** Capacity in cartons — default 10. */
  cartonCapacity?: number;
  warehouseId?: string | null;
  receiveBatchId?: string | null;
  notes?: string | null;
  consolidatedIntoPositionId?: string | null;
  closeReason?: string | null;
  closedAt?: unknown;
  assignedBy?: string | null;
  lastConsolidatedAt?: unknown;
  lastConsolidatedBy?: string | null;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PalletStoragePositionContent {
  id: string;
  sku?: string | null;
  productName?: string | null;
  quantity?: number;
  notes?: string | null;
  inventoryId?: string | null;
  receiveBatchId?: string | null;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserBoxForwardingPricing {
  id: string;
  userId?: string;
  price: number;
  updatedAt?: unknown;
  createdAt?: unknown;
}

export interface UserPalletForwardingPricing {
  id: string;
  userId?: string;
  price: number;
  updatedAt?: unknown;
  createdAt?: unknown;
}

export interface UserPalletExistingInventoryPricing {
  id: string;
  userId?: string;
  price: number;
  updatedAt?: unknown;
  createdAt?: unknown;
}

export interface UserContainerHandlingPricing {
  id: string;
  userId?: string;
  containerSize: ContainerSize;
  price: number;
  updatedAt?: unknown;
  createdAt?: unknown;
}

export interface UserAdditionalServicesPricing {
  id: string;
  userId?: string;
  bubbleWrapPrice?: number;
  stickerRemovalPrice?: number;
  warningLabelPrice?: number;
  extraServices?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
}

export interface PricingProfileMeta {
  id: string;
  kind: "global" | "custom";
  label: string;
  userId?: string | null;
  createdAt?: unknown;
  updatedAt?: unknown;
}
