/** Mark existing partner org setup complete so live testing isn't blocked by new wizard. */
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require = createRequire(
  path.resolve(
    "c:/Users/zains/Desktop/Sir Arhsad Iqbal/PSF StockFlow/PSF-StockFlow-main/package.json"
  )
);
const admin = require("firebase-admin");
const envText = fs.readFileSync(
  "c:/Users/zains/Desktop/Sir Arhsad Iqbal/PSF StockFlow/PSF-StockFlow-main/.env.local",
  "utf8"
);
const env = {};
for (const line of envText.split(/\r?\n/)) {
  if (!line || line.startsWith("#")) continue;
  const i = line.indexOf("=");
  if (i < 0) continue;
  let v = line.slice(i + 1).trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
    v = v.slice(1, -1);
  env[line.slice(0, i).trim()] = v;
}
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "psf-stockflow",
      clientEmail: env.FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey: String(env.FIREBASE_ADMIN_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
    }),
  });
}
const orgId = process.argv[2] || "transportpro";
await admin.firestore().collection("organizations").doc(orgId).set(
  {
    partnerSetupCompletedAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  },
  { merge: true }
);
console.log("Marked partnerSetupCompletedAt for", orgId);
process.exit(0);
