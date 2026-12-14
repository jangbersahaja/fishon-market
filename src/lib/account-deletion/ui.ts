/**
 * Pure helpers for the account-deletion screens, kept out of the React
 * components so they can be unit-tested without a DOM.
 */

/** Shape of GET /api/account/deletion (see design section 8.1). */
export interface DeletionOverviewDTO {
  accountStatus: string;
  canRequest: boolean;
  request: {
    id: string;
    status: string;
    requestedAt: string;
    scheduledFor: string;
    blockers: { codes?: string[]; counts?: Record<string, number> } | null;
  } | null;
  gracePeriodDays: number;
  messageRetentionDays: number | null;
  outstanding: { codes: string[]; counts: Record<string, number> };
  deletes: string[];
  retains: { item: string; reason: string }[];
}

/** Which screen to show. */
export type FlowView =
  | "request" // no request yet: preview, then confirm
  | "waiting" // PENDING / AWAITING_RESOLUTION: can cancel
  | "processing" // the worker holds it: read-only
  | "unavailable"; // cannot request (e.g. ADMIN, or already deleted)

export function viewFor(o: DeletionOverviewDTO): FlowView {
  const status = o.request?.status;
  if (status === "PENDING" || status === "AWAITING_RESOLUTION") return "waiting";
  if (status === "PROCESSING") return "processing";
  if (o.canRequest) return "request";
  return "unavailable";
}

/** Error codes the API can return, each with a translated message. */
export const KNOWN_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ROLE_NOT_ELIGIBLE",
  "CONFIRMATION_REQUIRED",
  "IDEMPOTENCY_KEY_REQUIRED",
  "IDEMPOTENCY_KEY_CONFLICT",
  "CODE_REQUIRED",
  "CODE_INVALID",
  "CODE_EXPIRED",
  "RATE_LIMITED",
  "DELETION_ALREADY_REQUESTED",
  "ACCOUNT_NOT_ACTIVE",
  "NO_OPEN_REQUEST",
  "NOT_CANCELLABLE",
  "USER_NOT_FOUND",
  "EMAIL_SEND_FAILED",
  "INTERNAL_ERROR",
] as const;

/** Translation key under `errors.` for an API error code; "generic" if unknown. */
export function errorKey(code: unknown): string {
  return typeof code === "string" &&
    (KNOWN_ERROR_CODES as readonly string[]).includes(code)
    ? code
    : "generic";
}

/** Blocker codes the user should see. Internal codes (policy) are hidden. */
export const USER_FACING_BLOCKERS = [
  "ACTIVE_BOOKINGS",
  "REFUND_IN_PROGRESS",
  "PAYMENT_SESSION_OPEN",
  "POST_TRIP_HOLD",
] as const;

export function visibleBlockers(codes: unknown): string[] {
  if (!Array.isArray(codes)) return [];
  return codes.filter(
    (c): c is string =>
      typeof c === "string" &&
      (USER_FACING_BLOCKERS as readonly string[]).includes(c)
  );
}

/** A fresh Idempotency-Key. Reuse it for retries of the same attempt. */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  // Fallback for very old browsers: 128 random bits as hex.
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The confirm button is enabled only for a 6-digit code and the typed word. */
export function canSubmit(code: string, confirmation: string): boolean {
  return /^\d{6}$/.test(code.trim()) && confirmation === "DELETE";
}

/** "7 January 2027" / "7 Januari 2027" in Malaysia time. */
export function formatLongDate(iso: string | Date, locale: string): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(locale === "ms" ? "ms-MY" : "en-MY", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kuala_Lumpur",
  });
}
