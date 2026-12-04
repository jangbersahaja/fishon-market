/**
 * Helpers for the keyless mobile charter proxy (/api/mobile/charters).
 *
 * The response shape must match the captain public API
 * (/api/public/v1/charters) so the mobile parser does not change. Only
 * personal or internal keys are removed; everything else passes through.
 */

/** Charter ids are cuids. Restrict to a safe charset before building URLs. */
const CHARTER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidCharterId(id: unknown): id is string {
  return typeof id === "string" && CHARTER_ID_PATTERN.test(id);
}

/**
 * Keys removed at any depth of the charter object.
 * - phone, backupPhone: personal phone numbers (captain.phone is the one the
 *   captain API sends today; backupPhone exists on charters and profiles)
 * - email: personal email (not sent today, stripped defensively)
 * - ownerId, userId: internal user ids
 */
const STRIPPED_KEYS = new Set([
  "phone",
  "backupPhone",
  "email",
  "ownerId",
  "userId",
]);

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (value && typeof value === "object") {
    // Leave Date and other non-plain objects alone (JSON input only has plain ones)
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (STRIPPED_KEYS.has(key)) continue;
      out[key] = strip(v);
    }
    return out;
  }
  return value;
}

/** Remove personal/internal fields from one charter object. */
export function toPublicCharter<T extends object>(charter: T): T {
  return strip(charter) as T;
}

export const LIST_CACHE_CONTROL =
  "public, s-maxage=300, stale-while-revalidate=600";
export const DETAIL_CACHE_CONTROL =
  "public, s-maxage=60, stale-while-revalidate=300";
