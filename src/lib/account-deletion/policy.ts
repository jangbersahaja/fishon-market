/**
 * Account deletion retention policy (market).
 *
 * One reviewable place for every retention choice. A value of `null` means
 * "legal / finance have not decided": it is never treated as a default.
 * `assertPolicyReady()` refuses to call the policy ready while any REQUIRED
 * value is null, and the purge worker only writes when the policy is ready AND
 * the operator has enabled purge AND approved this exact `version`.
 *
 * See .kiro/specs/account-deletion/design.md sections 4 and 12.
 */

export type BookingParticipantsAction = "ANONYMIZE" | "RETAIN";
export type TextAction = "CLEAR" | "RETAIN";
export type ReviewsAction = "KEEP_ANONYMOUS" | "REMOVE";
/**
 * What happens to chat messages when an account is purged:
 * - RETAIN: keep them as they are
 * - REDACT: blank the angler's text and the booking snapshots now
 * - DELETE_LATER: keep them for `messageRetentionDaysAfterDeletion` days after
 *   the purge (the display name is replaced at once), then delete the chat
 */
export type MessageContentAction = "RETAIN" | "REDACT" | "DELETE_LATER";
export type LogAction = "REDACT" | "RETAIN";
export type AnalyticsAction = "UNLINK" | "RETAIN";
export type NewsletterAction = "DELETE" | "RETAIN";
export type EmailHashAction = "STORE" | "SKIP";

export interface DeletionPolicy {
  /** Bump on every change. Legal approves a specific version. */
  version: string;
  /** Decided by the owner: 30 days. */
  gracePeriodDays: number;
  /** REQUIRED. Days after a trip completes before the account can be purged. */
  postCompletionHoldDays: number | null;
  /** NOT enforced in v1 (no automatic deletion of retained records). */
  retainedRecordRetentionDays: number | null;
  /**
   * Days after the purge before the chat is deleted. REQUIRED when
   * categories.messageContent is DELETE_LATER, ignored otherwise.
   */
  messageRetentionDaysAfterDeletion: number | null;
  categories: {
    bookingParticipants: BookingParticipantsAction | null;
    bookingFreeText: TextAction | null;
    reviews: ReviewsAction | null;
    /** REQUIRED. Chat content may be dispute evidence (see MessageContentAction). */
    messageContent: MessageContentAction | null;
    emailLogs: LogAction | null;
    smsLogs: LogAction | null;
    analytics: AnalyticsAction | null;
    newsletter: NewsletterAction | null;
    emailHash: EmailHashAction | null;
  };
}

/**
 * Keys that MUST be non-null before any purge write.
 * Paths are dot-separated into DeletionPolicy.
 */
export const REQUIRED_POLICY_KEYS = [
  "postCompletionHoldDays",
  "categories.messageContent",
] as const;

export const DELETION_POLICY: DeletionPolicy = {
  version: "2026-12-v1",
  gracePeriodDays: 30,
  // Q1, answered by the owner: no refund is possible once a trip is completed,
  // so there is no account hold after completion.
  postCompletionHoldDays: 0,
  retainedRecordRetentionDays: null, // Q2: not enforced in v1
  // Q4, answered by the owner: chat records are removed 30 days after deletion.
  messageRetentionDaysAfterDeletion: 30,
  categories: {
    bookingParticipants: "ANONYMIZE", // Q3: CONFIRM
    bookingFreeText: "CLEAR", // CONFIRM
    reviews: "KEEP_ANONYMOUS", // Q5: CONFIRM
    messageContent: "DELETE_LATER", // Q4: chat removed 30 days after deletion
    emailLogs: "REDACT", // Q6: CONFIRM
    smsLogs: "REDACT", // Q6: CONFIRM
    analytics: "UNLINK",
    newsletter: "DELETE", // Q11: CONFIRM
    emailHash: "STORE", // Q10: CONFIRM (stored at purge time only; not used yet)
  },
};

function getByPath(obj: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (acc, key) =>
        acc && typeof acc === "object"
          ? (acc as Record<string, unknown>)[key]
          : undefined,
      obj
    );
}

export interface PolicyReadiness {
  ready: boolean;
  /** Required keys that are still null / undefined. */
  missing: string[];
}

/** A day count must be a whole number, zero or more. 0 is a real value. */
function isDays(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/** Is every REQUIRED value filled in (and sensible)? */
export function assertPolicyReady(
  policy: DeletionPolicy = DELETION_POLICY
): PolicyReadiness {
  const missing: string[] = REQUIRED_POLICY_KEYS.filter((key) => {
    const v = getByPath(policy, key);
    if (v === null || v === undefined) return true;
    return key === "postCompletionHoldDays" ? !isDays(v) : false;
  });

  // DELETE_LATER needs its number of days.
  if (
    policy.categories.messageContent === "DELETE_LATER" &&
    !isDays(policy.messageRetentionDaysAfterDeletion)
  ) {
    missing.push("messageRetentionDaysAfterDeletion");
  }
  return { ready: missing.length === 0, missing };
}

/**
 * When to delete a purged account's chat, or null when the policy does not
 * schedule a delayed deletion (the chat is redacted or retained instead, or
 * the number of days is not usable).
 */
export function chatDeleteDate(
  now: Date,
  policy: DeletionPolicy = DELETION_POLICY
): Date | null {
  if (policy.categories.messageContent !== "DELETE_LATER") return null;
  const days = policy.messageRetentionDaysAfterDeletion;
  if (!isDays(days)) return null;
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

type Env = Record<string, string | undefined>;

/** Operator switch. Anything other than the exact string "true" is off. */
export function isPurgeEnabled(env: Env = process.env): boolean {
  return env.ACCOUNT_DELETION_PURGE_ENABLED === "true";
}

/** The policy version the operator (legal) approved. */
export function approvedPolicyVersion(env: Env = process.env): string | null {
  const v = env.ACCOUNT_DELETION_APPROVED_POLICY_VERSION?.trim();
  return v ? v : null;
}

export type PurgeBlockReason =
  | "POLICY_INCOMPLETE"
  | "PURGE_DISABLED"
  | "POLICY_VERSION_NOT_APPROVED";

export interface PurgeDecision {
  /** true only when every gate is open. Otherwise the worker does a dry run. */
  allowed: boolean;
  reasons: PurgeBlockReason[];
  missing: string[];
}

/**
 * The three gates from requirements R9.4. The worker may write only when
 * `allowed` is true; otherwise it logs a dry-run summary and leaves the request
 * in AWAITING_RESOLUTION with blocker code POLICY_NOT_APPROVED.
 */
export function canPurge(
  policy: DeletionPolicy = DELETION_POLICY,
  env: Env = process.env
): PurgeDecision {
  const reasons: PurgeBlockReason[] = [];
  const readiness = assertPolicyReady(policy);
  if (!readiness.ready) reasons.push("POLICY_INCOMPLETE");
  if (!isPurgeEnabled(env)) reasons.push("PURGE_DISABLED");
  if (approvedPolicyVersion(env) !== policy.version) {
    reasons.push("POLICY_VERSION_NOT_APPROVED");
  }
  return {
    allowed: reasons.length === 0,
    reasons,
    missing: readiness.missing,
  };
}

/** Scheduled purge date for a request made at `from`. */
export function scheduledFor(
  from: Date,
  policy: DeletionPolicy = DELETION_POLICY
): Date {
  return new Date(from.getTime() + policy.gracePeriodDays * 24 * 60 * 60 * 1000);
}
