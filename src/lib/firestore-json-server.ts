/**
 * Admin SDK → JSON. Firestore Timestamps become `{ __pcxTs: [seconds, nanoseconds] }`
 * so the browser can rebuild real `Timestamp` objects (see firestore-json-client.ts).
 * Server-only usage (API routes); no imports so it is safe to bundle anywhere.
 */
export const FIRESTORE_JSON_TIMESTAMP_KEY = "__pcxTs";

function isAdminTimestamp(v: object): v is { seconds: number; nanoseconds: number } {
  const t = v as { seconds?: unknown; nanoseconds?: unknown; toMillis?: unknown };
  return (
    typeof t.seconds === "number" &&
    typeof t.nanoseconds === "number" &&
    typeof t.toMillis === "function"
  );
}

export function toFirestoreJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "object") return value;

  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) return null;
    return {
      [FIRESTORE_JSON_TIMESTAMP_KEY]: [Math.floor(ms / 1000), (ms % 1000) * 1_000_000],
    };
  }
  if (Array.isArray(value)) return value.map(toFirestoreJson);

  const obj = value as Record<string, unknown>;
  if (isAdminTimestamp(obj)) {
    return { [FIRESTORE_JSON_TIMESTAMP_KEY]: [obj.seconds, obj.nanoseconds] };
  }
  // DocumentReference → path string
  if (typeof obj.path === "string" && typeof obj.collection === "function") {
    return obj.path;
  }
  // GeoPoint
  if (
    typeof obj.latitude === "number" &&
    typeof obj.longitude === "number" &&
    typeof obj.isEqual === "function"
  ) {
    return { latitude: obj.latitude, longitude: obj.longitude };
  }
  // Bytes / Buffer: not used by these collections.
  if (typeof Uint8Array !== "undefined" && value instanceof Uint8Array) return null;

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = toFirestoreJson(v);
  }
  return out;
}
