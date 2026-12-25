export function PartnerProductPreview() {
  return (
    <div className="wl-preview" aria-hidden>
      <div className="wl-preview-back wl-preview-back-a" />
      <div className="wl-preview-back wl-preview-back-b" />
      <div className="wl-preview-dash">
        <aside>
          <div className="wl-preview-brand">
            <span>P</span>
            PrepCorex
          </div>
          <b>Dashboard</b>
          <i>Receive</i>
          <i>Inventory</i>
          <i>Orders</i>
          <i>Reports</i>
        </aside>
        <div className="wl-preview-main">
          <div className="wl-preview-head">
            <strong>Dashboard</strong>
            <em>Your Brand Portal</em>
          </div>
          <div className="wl-preview-kpis">
            <div><small>Orders Shipped</small><b>1,238</b></div>
            <div><small>Units Shipped</small><b>2,567</b></div>
            <div><small>On-Time Ship</small><b>98.6%</b></div>
            <div><small>Open Returns</small><b>32</b></div>
          </div>
          <div className="wl-preview-chart">
            <span>Orders Over Time</span>
            <svg viewBox="0 0 260 80" preserveAspectRatio="none">
              <path d="M0 62 L28 54 L56 58 L84 34 L112 42 L140 30 L168 36 L196 22 L224 26 L260 12 L260 80 L0 80 Z" fill="rgba(37,99,235,0.12)" />
              <polyline points="0,62 28,54 56,58 84,34 112,42 140,30 168,36 196,22 224,26 260,12" fill="none" stroke="#2563eb" strokeWidth="2.4" />
            </svg>
          </div>
          <div className="wl-preview-ops">
            <div><small>Receiving</small><b>12</b></div>
            <div><small>In Progress</small><b>28</b></div>
            <div><small>Ready to Ship</small><b>64</b></div>
            <div><small>Shipped Today</small><b>1,238</b></div>
          </div>
        </div>
      </div>
    </div>
  );
}
