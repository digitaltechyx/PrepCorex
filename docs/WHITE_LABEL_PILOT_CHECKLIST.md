# White-label pilot checklist (Phase 9)

Use this runbook for one **Subscription** sandbox and one **Agency** sandbox before a real partner go-live.

## Prerequisites (ops)

- [ ] Firestore rules deployed (includes `organizations/{id}/agencyStaff` + `auditLog`)
- [ ] Env set on Vercel (prod + preview as needed):
  - [ ] `ORG_CONNECTORS_SECRET` (or rely on `GOOGLE_CLIENT_SECRET` fallback)
  - [ ] `INTEGRATIONS_PUBLIC_URL` / `NEXT_PUBLIC_INTEGRATIONS_HOST` (Option A shared host, e.g. `https://integrations.prepcorex.com`)
  - [ ] Existing Stripe / SMTP / Google OAuth / marketplace app credentials
- [ ] Partner Stripe API keys can be saved in Organization settings. Buy Labels still charge PrepCorex Stripe.
- [ ] DNS + SSL for partner pilot domains and for integrations host (same Vercel project is fine)
- [ ] Firebase Auth → authorized domains include partner hosts + integrations host if used for auth pages

## A. Subscription pilot org

1. [ ] Admin → Organizations → Create (model **Subscription**, status Draft)
2. [ ] Set primary domain, branding (logo, colors, email from-name)
3. [ ] Save feature pack; confirm Warehouse Ops on/off matches deal
4. [ ] Invite / link partner owner user; confirm pack ceiling on their profile
5. [ ] Partner Organization settings → Payments: paste Stripe publishable + secret keys and Connect
6. [ ] Connectors → partner SMTP (save + test). Ops media uses Firebase Storage (no partner Drive)
7. [ ] DNS live → open partner host → login shows partner branding (not PrepCorex marketing)
8. [ ] Smoke: create inbound, invoice pay path, one marketplace connect if pack includes it, Ops screen if sold
9. [ ] Mark org **Active**

## B. Agency pilot org

1. [ ] Create org with model **Agency**
2. [ ] Complete branding / domain / pack / Stripe API keys / connectors as above
3. [ ] **Agency staff** → assign a PrepCorex operator UID (ops/admin/full); confirm audit log entry
4. [ ] Confirm assignee keeps master `organizationId` and gains `agencyOrgIds` + `agencyStaff` doc
5. [ ] Revoke test assignee; confirm audit + inactive staff
6. [ ] Smoke warehouse / admin flows as co-manage staff where applicable
7. [ ] Mark org **Active**

## C. Integrations host (Option A)

1. [ ] `GET` or `POST /api/integrations/reconnect` with `{ "platform": "meta" }` → copy redirect URLs
2. [ ] Register those URLs once in Shopify / Etsy / TikTok / Amazon / ShipStation developer portals
3. [ ] Partner UI remains on partner domain; OAuth callback hits integrations host
4. [ ] For an existing ShipStation connection: `POST /api/integrations/reconnect` `{ "platform": "shipstation", "connectionId": "…" }` heals webhooks
5. [ ] Confirm no new every-minute crons were added for heal-all

## D. Sign-off

- [ ] Subscription pilot signed off by ops
- [ ] Agency pilot signed off by ops
- [ ] Contract language mentions shared integrations host for OAuth/webhooks
- [ ] MSA / legal entity text set for partner (Subscription) or dual terms (Agency)

## Out of scope for this checklist

- Per-partner Firebase projects
- Per-partner marketplace developer apps (unless a deal requires Option B/C)
- Carrier account isolation beyond display name (platform Shippo/ShipBest v1 default)
