import { Timestamp } from "firebase/firestore";

const TS_KEY = "__pcxTs";

/** Rebuilds real Firestore `Timestamp`s from `toFirestoreJson` payloads (Admin SDK API routes). */
export function reviveFirestoreJson<T = unknown>(value: unknown): T {
  if (value === null || typeof value !== "object") return value as T;
  if (Array.isArray(value)) return value.map((v) => reviveFirestoreJson(v)) as T;

  const obj = value as Record<string, unknown>;
  const ts = obj[TS_KEY];
  if (
    Array.isArray(ts) &&
    ts.length === 2 &&
    typeof ts[0] === "number" &&
    typeof ts[1] === "number"
  ) {
    return new Timestamp(ts[0], ts[1]) as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = reviveFirestoreJson(v);
  }
  return out as T;
}
