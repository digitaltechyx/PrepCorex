"use client";

import { useEffect, useId, useState } from "react";

const SLIDE_MS = 4200;

type SlideId =
  | "dashboard"
  | "notifications"
  | "inbound"
  | "outbound"
  | "returns"
  | "inventory"
  | "integrations"
  | "orders"
  | "labels";

const SLIDES: { id: SlideId; label: string; nav: string }[] = [
  { id: "dashboard", label: "Admin Dashboard", nav: "Dashboard" },
  { id: "notifications", label: "Notifications", nav: "Notifications" },
  { id: "inbound", label: "Inbound Evidence", nav: "Inventory" },
  { id: "outbound", label: "Outbound Evidence", nav: "Notifications" },
  { id: "returns", label: "Product Returns", nav: "Product Returns" },
  { id: "inventory", label: "Inventory Management", nav: "Inventory" },
  { id: "integrations", label: "Integrations hub", nav: "Integration" },
  { id: "orders", label: "Shopify Orders", nav: "Shopify Orders" },
  { id: "labels", label: "Buy Label", nav: "Buy Labels" },
];

const NAV_ITEMS = [
  "Dashboard",
  "Inventory",
  "Notifications",
  "Buy Labels",
  "Product Returns",
  "Integration",
  "Shopify Orders",
];

function PreviewSidebar({ active }: { active: string }) {
  return (
    <aside className="wl-app-side">
      <img src="/PCX%20Testing-16.svg" alt="" className="wl-app-logo" />
      <div className="wl-app-search">Search menu</div>
      {NAV_ITEMS.map((item) => (
        <span key={item} className={item === active ? "is-on" : undefined}>
          {item}
        </span>
      ))}
    </aside>
  );
}

function Kpi({
  title,
  value,
  hint,
  tone,
}: {
  title: string;
  value: string;
  hint: string;
  tone: string;
}) {
  return (
    <div className={`wl-kpi wl-kpi-${tone}`}>
      <i />
      <b>{value}</b>
      <small>{title}</small>
      <em>{hint}</em>
    </div>
  );
}

function DashboardSlide() {
  return (
    <div className="wl-page-plain">
      <header className="wl-plain-head">
        <div>
          <strong>Admin Dashboard</strong>
          <span>PrepCorex — operations overview</span>
        </div>
        <em>Last 7 days</em>
      </header>
      <div className="wl-kpi-grid">
        <Kpi title="Pending Requests" value="10" hint="Awaiting admin action" tone="indigo" />
        <Kpi title="Today Shipped Orders" value="46" hint="Shipments recorded" tone="teal" />
        <Kpi title="Today Received Inventory" value="128" hint="Units added" tone="amber" />
        <Kpi title="Shopify Orders" value="19" hint="Unfulfilled" tone="green" />
      </div>
      <div className="wl-chart-card">
        <span>Orders and inbound over time</span>
        <svg viewBox="0 0 280 78" preserveAspectRatio="none" aria-hidden>
          <path
            d="M0 58 L28 50 L56 54 L84 36 L112 42 L140 28 L168 34 L196 20 L224 26 L280 12 L280 78 L0 78 Z"
            fill="rgba(26,35,126,0.1)"
          />
          <polyline
            points="0,58 28,50 56,54 84,36 112,42 140,28 168,34 196,20 224,26 280,12"
            fill="none"
            stroke="#1A237E"
            strokeWidth="2.2"
          />
        </svg>
      </div>
    </div>
  );
}

function NotificationsSlide() {
  const rows = [
    ["Inbound", "Wireless Earbuds Case", "SKU-1042", "Pending approval"],
    ["Outbound", "Shopify #1842", "3 units", "Pending"],
    ["Return", "Travel Mug 20oz", "SKU-2210", "Pending"],
    ["Wallet", "Buy Labels top-up", "$250.00", "Pending"],
  ];
  return (
    <div className="wl-page-card">
      <header className="wl-grad wl-grad-indigo">
        <strong>Notifications</strong>
        <span>Process shipment, inventory, inbound batches, return, dispose & delete requests</span>
      </header>
      <div className="wl-tabs">
        <b>All</b>
        <b className="is-on">Pending 10</b>
        <b>Approved</b>
        <b>In Progress</b>
      </div>
      <div className="wl-rows">
        {rows.map(([type, name, meta, status]) => (
          <div key={name} className="wl-row">
            <i>{type}</i>
            <div>
              <strong>{name}</strong>
              <span>{meta}</span>
            </div>
            <em>{status}</em>
          </div>
        ))}
      </div>
    </div>
  );
}

function InboundSlide() {
  return (
    <div className="wl-page-plain">
      <header className="wl-plain-head">
        <div>
          <strong>Inbound Evidence</strong>
          <span>Wireless Earbuds Case · SKU-1042</span>
        </div>
        <em>Received 48 / 48</em>
      </header>
      <div className="wl-evidence-meta">
        <div>
          <small>Tracking</small>
          <b>1Z999AA10123456784</b>
        </div>
        <div>
          <small>Warehouse receive</small>
          <b>Good 48 · Damaged 0</b>
        </div>
      </div>
      <div className="wl-photos">
        <figure className="wl-photo wl-photo-carton">
          <figcaption>Carton</figcaption>
        </figure>
        <figure className="wl-photo wl-photo-sku">
          <figcaption>SKU label</figcaption>
        </figure>
        <figure className="wl-photo wl-photo-units">
          <figcaption>Contents</figcaption>
        </figure>
      </div>
      <p className="wl-evidence-note">Files shared by the warehouse. Clients see the same inbound proof.</p>
    </div>
  );
}

function OutboundSlide() {
  return (
    <div className="wl-page-plain">
      <header className="wl-plain-head">
        <div>
          <strong>Outbound Evidence</strong>
          <span>Shopify #1842 · dispatched today</span>
        </div>
        <em>Shipped</em>
      </header>
      <div className="wl-evidence-meta">
        <div>
          <small>Tracking</small>
          <b>9400 1118 9922 3344 5566 77</b>
        </div>
        <div>
          <small>Carrier</small>
          <b>USPS Ground Advantage</b>
        </div>
      </div>
      <div className="wl-photos">
        <figure className="wl-photo wl-photo-pack">
          <figcaption>Packed carton</figcaption>
        </figure>
        <figure className="wl-photo wl-photo-label">
          <figcaption>Shipping label</figcaption>
        </figure>
        <figure className="wl-photo wl-photo-seal">
          <figcaption>Sealed parcel</figcaption>
        </figure>
      </div>
      <p className="wl-evidence-note">Label photos stay on the outbound tracker for the client portal.</p>
    </div>
  );
}

function ReturnsSlide() {
  const rows = [
    ["Travel Mug 20oz", "SKU-2210", "Arrived", "2"],
    ["Yoga Mat Pro", "SKU-3308", "Pending", "1"],
    ["Desk Lamp Mini", "SKU-4411", "Restocked", "4"],
  ];
  return (
    <div className="wl-page-plain">
      <header className="wl-plain-head">
        <div>
          <strong>Product Returns</strong>
          <span>All client return requests</span>
        </div>
      </header>
      <div className="wl-table">
        <div className="wl-table-head">
          <span>Product</span>
          <span>SKU</span>
          <span>Status</span>
          <span>Qty</span>
        </div>
        {rows.map(([name, sku, status, qty]) => (
          <div key={sku} className="wl-table-row">
            <span>{name}</span>
            <span>{sku}</span>
            <em className={status === "Pending" ? "is-warn" : "is-ok"}>{status}</em>
            <span>{qty}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function InventorySlide() {
  const rows = [
    ["Wireless Earbuds Case", "SKU-1042", "186"],
    ["Travel Mug 20oz", "SKU-2210", "42"],
    ["Yoga Mat Pro", "SKU-3308", "9"],
  ];
  return (
    <div className="wl-page-card">
      <header className="wl-grad wl-grad-purple">
        <strong>Inventory Management</strong>
        <span>On-hand SKUs, receive photos, and low-stock quantities</span>
      </header>
      <div className="wl-table wl-table-pad">
        <div className="wl-table-head">
          <span>Product</span>
          <span>SKU</span>
          <span>Available</span>
        </div>
        {rows.map(([name, sku, qty]) => (
          <div key={sku} className="wl-table-row wl-table-3">
            <span>{name}</span>
            <span>{sku}</span>
            <b>{qty}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

function IntegrationsSlide() {
  const cards = [
    ["Shopify", "Connected", "2 stores"],
    ["Amazon", "Connected", "1 seller"],
    ["eBay", "Available", "Connect"],
    ["TikTok Shop", "Available", "Connect"],
  ];
  return (
    <div className="wl-page-plain">
      <header className="wl-plain-head">
        <div>
          <strong>Integrations hub</strong>
          <span>Sync orders and inventory from assigned stores</span>
        </div>
      </header>
      <div className="wl-int-grid">
        {cards.map(([name, status, meta]) => (
          <div key={name} className="wl-int-card">
            <strong>{name}</strong>
            <span>{meta}</span>
            <em className={status === "Connected" ? "is-ok" : undefined}>{status}</em>
          </div>
        ))}
      </div>
    </div>
  );
}

function OrdersSlide() {
  const rows = [
    ["#1842", "Ava Chen", "Unfulfilled", "$48.20"],
    ["#1841", "Noah Patel", "Unfulfilled", "$22.00"],
    ["#1838", "Mia Lopez", "Fulfilled", "$76.40"],
  ];
  return (
    <div className="wl-page-plain">
      <header className="wl-plain-head">
        <div>
          <strong>Shopify Orders</strong>
          <span>Unfulfilled orders ready for Quick Fulfill or Buy Labels</span>
        </div>
      </header>
      <div className="wl-order-kpis">
        <div>
          <small>Unfulfilled</small>
          <b>19</b>
        </div>
        <div>
          <small>Stores</small>
          <b>2</b>
        </div>
        <div>
          <small>Today</small>
          <b>7</b>
        </div>
      </div>
      <div className="wl-table">
        <div className="wl-table-head">
          <span>Order</span>
          <span>Customer</span>
          <span>Status</span>
          <span>Total</span>
        </div>
        {rows.map(([id, name, status, total]) => (
          <div key={id} className="wl-table-row">
            <span>{id}</span>
            <span>{name}</span>
            <em className={status === "Unfulfilled" ? "is-warn" : "is-ok"}>{status}</em>
            <span>{total}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function LabelsSlide() {
  return (
    <div className="wl-page-card">
      <header className="wl-grad wl-grad-cyan">
        <strong>Buy Label</strong>
        <span>Purchase shipping labels from the admin dashboard</span>
      </header>
      <div className="wl-label-grid">
        <div>
          <small>Ship to</small>
          <b>Ava Chen</b>
          <span>Austin, TX 78701</span>
        </div>
        <div>
          <small>Package</small>
          <b>12 × 8 × 4 in</b>
          <span>1.4 lb · SKU-1042 × 2</span>
        </div>
      </div>
      <div className="wl-rates">
        <div className="is-on">
          <span>USPS Ground Advantage</span>
          <b>$6.42</b>
        </div>
        <div>
          <span>UPS Ground</span>
          <b>$9.18</b>
        </div>
      </div>
    </div>
  );
}

function SlideBody({ id }: { id: SlideId }) {
  if (id === "notifications") return <NotificationsSlide />;
  if (id === "inbound") return <InboundSlide />;
  if (id === "outbound") return <OutboundSlide />;
  if (id === "returns") return <ReturnsSlide />;
  if (id === "inventory") return <InventorySlide />;
  if (id === "integrations") return <IntegrationsSlide />;
  if (id === "orders") return <OrdersSlide />;
  if (id === "labels") return <LabelsSlide />;
  return <DashboardSlide />;
}

export function PartnerProductPreview() {
  const labelId = useId();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const slide = SLIDES[index] ?? SLIDES[0];

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduceMotion(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (paused || reduceMotion) return;
    const timer = window.setInterval(() => {
      setIndex((current) => (current + 1) % SLIDES.length);
    }, SLIDE_MS);
    return () => window.clearInterval(timer);
  }, [paused, reduceMotion]);

  return (
    <div
      className="wl-preview"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="wl-preview-back wl-preview-back-a" />
      <div className="wl-preview-back wl-preview-back-b" />
      <div className="wl-preview-dash">
        <PreviewSidebar active={slide.nav} />
        <div className="wl-preview-stage" aria-live="polite" aria-labelledby={labelId}>
          {SLIDES.map((item, slideIndex) => (
            <div
              key={item.id}
              className={`wl-preview-slide${slideIndex === index ? " is-active" : ""}${
                slideIndex === (index - 1 + SLIDES.length) % SLIDES.length ? " is-prev" : ""
              }`}
              aria-hidden={slideIndex !== index}
            >
              <SlideBody id={item.id} />
            </div>
          ))}
        </div>
      </div>
      <div className="wl-preview-nav">
        <p id={labelId}>{slide.label}</p>
        <div className="wl-preview-dots" role="tablist" aria-label="Product screens">
          {SLIDES.map((item, slideIndex) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={slideIndex === index}
              aria-label={item.label}
              className={slideIndex === index ? "is-on" : undefined}
              onClick={() => setIndex(slideIndex)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
