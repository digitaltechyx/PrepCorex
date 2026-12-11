/**
 * Backfill organizationId onto business documents from parent users/{uid}.
 *
 * Usage (from PSF-wl-push, with GOOGLE_APPLICATION_CREDENTIALS or Firebase admin env):
 *   node scripts/backfill-organization-id.mjs --dry-run
 *   node scripts/backfill-organization-id.mjs --apply
 *
 * Defaults missing user.organizationId → prepcorex.
 * Does NOT deploy anything — run manually after Phase 2 code ships.
 */

import { initializeApp, applicationDefault, cert, getApps } from "firebase-admin/app";
import { getFirestore, FieldPath } from "firebase-admin/firestore";
import fs from "node:fs";
import path from "node:path";

const MASTER = "prepcorex";
const APPLY = process.argv.includes("--apply");
const DRY = !APPLY;

const SUBCOLLECTIONS = [
  "inventoryRequests",
  "inboundBatches",
  "shipmentRequests",
  "documentRequests",
  "invoices",
  "productReturns",
  "shopifyConnections",
];

function initAdmin() {
  if (getApps().length) return getFirestore();
  const keyPath =
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
    "";
  if (keyPath && fs.existsSync(path.resolve(keyPath))) {
    const json = JSON.parse(fs.readFileSync(path.resolve(keyPath), "utf8"));
    initializeApp({ credential: cert(json) });
  } else {
    initializeApp({ credential: applicationDefault() });
  }
  return getFirestore();
}

async function backfillUserSubcollections(db, userId, organizationId) {
  let updated = 0;
  for (const sub of SUBCOLLECTIONS) {
    const col = db.collection("users").doc(userId).collection(sub);
    let last = null;
    for (;;) {
      let q = col.orderBy(FieldPath.documentId()).limit(200);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      const batch = db.batch();
      let ops = 0;
      for (const doc of snap.docs) {
        const existing = String(doc.data()?.organizationId || "").trim();
        if (existing === organizationId) continue;
        if (DRY) {
          updated += 1;
          continue;
        }
        batch.set(doc.ref, { organizationId }, { merge: true });
        ops += 1;
        updated += 1;
      }
      if (!DRY && ops > 0) await batch.commit();
      last = snap.docs[snap.docs.length - 1];
      if (snap.size < 200) break;
    }
  }
  return updated;
}

async function backfillTopLevel(db, collectionName, userIdField, orgByUser) {
  let updated = 0;
  let last = null;
  for (;;) {
    let q = db.collection(collectionName).orderBy(FieldPath.documentId()).limit(200);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    const batch = db.batch();
    let ops = 0;
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      const existing = String(data.organizationId || "").trim();
      if (existing) continue;
      const uid = String(data[userIdField] || "").trim();
      const organizationId = orgByUser.get(uid) || MASTER;
      if (DRY) {
        updated += 1;
        continue;
      }
      batch.set(doc.ref, { organizationId }, { merge: true });
      ops += 1;
      updated += 1;
    }
    if (!DRY && ops > 0) await batch.commit();
    last = snap.docs[snap.docs.length - 1];
    if (snap.size < 200) break;
  }
  return updated;
}

async function main() {
  console.log(`[backfill-organization-id] mode=${DRY ? "dry-run" : "APPLY"}`);
  const db = initAdmin();

  const orgByUser = new Map();
  let userCount = 0;
  let last = null;
  for (;;) {
    let q = db.collection("users").orderBy(FieldPath.documentId()).limit(200);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    for (const doc of snap.docs) {
      const orgId = String(doc.data()?.organizationId || "").trim() || MASTER;
      orgByUser.set(doc.id, orgId);
      if (!String(doc.data()?.organizationId || "").trim() && !DRY) {
        await doc.ref.set({ organizationId: MASTER }, { merge: true });
      }
      userCount += 1;
    }
    last = snap.docs[snap.docs.length - 1];
    if (snap.size < 200) break;
  }
  console.log(`[backfill-organization-id] users mapped: ${userCount}`);

  let subUpdated = 0;
  for (const [userId, organizationId] of orgByUser) {
    subUpdated += await backfillUserSubcollections(db, userId, organizationId);
  }
  console.log(`[backfill-organization-id] user subdocs touched: ${subUpdated}`);

  const camera = await backfillTopLevel(db, "warehouseCameraSessions", "clientUserId", orgByUser);
  console.log(`[backfill-organization-id] warehouseCameraSessions: ${camera}`);

  const external = await backfillTopLevel(db, "external_invoices", "prepcorexClientUserId", orgByUser);
  console.log(`[backfill-organization-id] external_invoices: ${external}`);

  console.log(
    DRY
      ? "[backfill-organization-id] dry-run complete — re-run with --apply to write"
      : "[backfill-organization-id] apply complete"
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
