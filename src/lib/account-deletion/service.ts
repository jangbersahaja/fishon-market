import { prisma } from "@/lib/database/prisma";
import { DeletionError } from "./errors";
import {
  getOutstandingItems,
  type OutstandingItems,
} from "./outstanding";
import {
  DELETION_POLICY,
  scheduledFor,
  type DeletionPolicy,
} from "./policy";

/** Request + cancel + overview for market users (design sections 2 and 8). */

/** Roles that may delete their own account here. ADMIN must use support. */
export const ELIGIBLE_ROLES = ["ANGLER", "GUEST"] as const;

/** A request is "open" while it can still change an account. */
export const OPEN_STATUSES = [
  "PENDING",
  "AWAITING_RESOLUTION",
  "PROCESSING",
] as const;

/** The user may still cancel only before the worker takes the lease. */
const CANCELLABLE_STATUSES = ["PENDING", "AWAITING_RESOLUTION"] as const;

export type DeletionSource = "WEB" | "MOBILE" | "PUBLIC_PAGE";

export interface DeletionRequestView {
  id: string;
  status: string;
  requestedAt: Date;
  scheduledFor: Date;
  blockers: unknown;
}

function toView(r: {
  id: string;
  status: string;
  requestedAt: Date;
  scheduledFor: Date;
  blockers: unknown;
}): DeletionRequestView {
  return {
    id: r.id,
    status: r.status,
    requestedAt: r.requestedAt,
    scheduledFor: r.scheduledFor,
    blockers: r.blockers ?? null,
  };
}

function isUniqueViolation(e: unknown): boolean {
  return (
    !!e && typeof e === "object" && (e as { code?: string }).code === "P2002"
  );
}

export function isEligibleRole(role: string): boolean {
  return (ELIGIBLE_ROLES as readonly string[]).includes(role);
}

export interface RequestDeletionInput {
  userId: string;
  idempotencyKey: string;
  source: DeletionSource;
  reason?: string | null;
  now?: Date;
}

export interface RequestDeletionResult {
  request: DeletionRequestView;
  /** true when this was a retry of an earlier identical request */
  replayed: boolean;
}

export async function requestDeletion(
  input: RequestDeletionInput
): Promise<RequestDeletionResult> {
  const now = input.now ?? new Date();
  const reason = input.reason?.trim().slice(0, 500) || null;

  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: input.userId },
        select: { id: true, role: true, accountStatus: true },
      });
      if (!user) throw new DeletionError("USER_NOT_FOUND");

      // Same key again: return the original outcome (idempotent retry).
      const byKey = await tx.accountDeletionRequest.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (byKey) {
        if (byKey.userId !== user.id) {
          throw new DeletionError("IDEMPOTENCY_KEY_CONFLICT");
        }
        return { request: toView(byKey), replayed: true };
      }

      if (!isEligibleRole(user.role)) {
        throw new DeletionError("ROLE_NOT_ELIGIBLE");
      }

      const open = await tx.accountDeletionRequest.findFirst({
        where: { userId: user.id, status: { in: [...OPEN_STATUSES] } },
        orderBy: { requestedAt: "desc" },
      });
      if (open) {
        throw new DeletionError("DELETION_ALREADY_REQUESTED", {
          request: toView(open),
        });
      }

      if (user.accountStatus !== "ACTIVE") {
        throw new DeletionError("ACCOUNT_NOT_ACTIVE");
      }

      const when = scheduledFor(now);
      const created = await tx.accountDeletionRequest.create({
        data: {
          userId: user.id,
          userRole: user.role,
          status: "PENDING",
          source: input.source,
          reason,
          idempotencyKey: input.idempotencyKey,
          requestedAt: now,
          scheduledFor: when,
        },
      });

      // Login keeps working during the grace period so the user can cancel
      // and manage outstanding bookings; sessionVersion is NOT bumped here.
      await tx.user.update({
        where: { id: user.id },
        data: {
          accountStatus: "PENDING_DELETION",
          deletionRequestedAt: now,
          deletionScheduledFor: when,
        },
      });

      return { request: toView(created), replayed: false };
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;

    // Two requests raced. The aborted transaction wrote nothing, so read the
    // winner outside it (design section 3.3: one open request per user).
    const byKey = await prisma.accountDeletionRequest.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (byKey && byKey.userId === input.userId) {
      return { request: toView(byKey), replayed: true };
    }
    const open = await prisma.accountDeletionRequest.findFirst({
      where: { userId: input.userId, status: { in: [...OPEN_STATUSES] } },
      orderBy: { requestedAt: "desc" },
    });
    throw new DeletionError("DELETION_ALREADY_REQUESTED", {
      ...(open ? { request: toView(open) } : {}),
    });
  }
}

/** The caller's open request, if any (PENDING, AWAITING_RESOLUTION, PROCESSING). */
export async function findOpenRequest(
  userId: string
): Promise<DeletionRequestView | null> {
  const open = await prisma.accountDeletionRequest.findFirst({
    where: { userId, status: { in: [...OPEN_STATUSES] } },
    orderBy: { requestedAt: "desc" },
  });
  return open ? toView(open) : null;
}

/**
 * A request this user already made with this Idempotency-Key. Lets the route
 * answer a retry without asking for (and burning) a new confirmation code.
 */
export async function findRequestByKey(
  userId: string,
  idempotencyKey: string
): Promise<DeletionRequestView | null> {
  const found = await prisma.accountDeletionRequest.findUnique({
    where: { idempotencyKey },
  });
  if (!found) return null;
  if (found.userId !== userId) throw new DeletionError("IDEMPOTENCY_KEY_CONFLICT");
  return toView(found);
}

export interface CancelDeletionInput {
  userId: string;
  now?: Date;
}

export async function cancelDeletion(
  input: CancelDeletionInput
): Promise<{ status: "CANCELLED" }> {
  const now = input.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    // Conditional update: if the worker already took the lease (PROCESSING)
    // this matches nothing, so a cancel can never race a purge.
    const changed = await tx.accountDeletionRequest.updateMany({
      where: {
        userId: input.userId,
        status: { in: [...CANCELLABLE_STATUSES] },
      },
      data: { status: "CANCELLED", cancelledAt: now },
    });

    if (changed.count === 0) {
      const latest = await tx.accountDeletionRequest.findFirst({
        where: { userId: input.userId },
        orderBy: { requestedAt: "desc" },
      });
      if (!latest || latest.status === "CANCELLED") {
        throw new DeletionError("NO_OPEN_REQUEST");
      }
      throw new DeletionError("NOT_CANCELLABLE");
    }

    // Only a PENDING_DELETION account is restored; a DELETED one never is.
    await tx.user.updateMany({
      where: { id: input.userId, accountStatus: "PENDING_DELETION" },
      data: {
        accountStatus: "ACTIVE",
        deletionRequestedAt: null,
        deletionScheduledFor: null,
      },
    });

    return { status: "CANCELLED" as const };
  });
}

/** What the preview tells the user (R1.1). Static copy; i18n is a UI concern. */
export const DELETED_ITEMS = [
  "profile",
  "login",
  "saved_charters",
  "notifications",
  "promo_assignments",
  "avatar",
] as const;

const FINANCIAL_ITEMS = [
  { item: "bookings_and_payments", reason: "financial_records" },
  { item: "refund_records", reason: "financial_records" },
] as const;

/**
 * What is kept after deletion and why. Chat is listed only when the policy
 * keeps it for a while before deleting it (DELETE_LATER).
 */
export function retainedItems(
  policy: DeletionPolicy = DELETION_POLICY
): { item: string; reason: string }[] {
  const items: { item: string; reason: string }[] = [...FINANCIAL_ITEMS];
  if (
    policy.categories.messageContent === "DELETE_LATER" &&
    policy.messageRetentionDaysAfterDeletion !== null
  ) {
    items.push({ item: "chat_messages", reason: "dispute_window" });
  }
  return items;
}

/** @deprecated use retainedItems(); kept for callers that want the base list. */
export const RETAINED_ITEMS = FINANCIAL_ITEMS;

export interface DeletionOverview {
  accountStatus: string;
  canRequest: boolean;
  request: DeletionRequestView | null;
  gracePeriodDays: number;
  /** Days chat is kept after deletion, or null when it is not kept for a delay. */
  messageRetentionDays: number | null;
  outstanding: OutstandingItems;
  deletes: readonly string[];
  retains: readonly { item: string; reason: string }[];
}

export async function getDeletionOverview(
  userId: string,
  now: Date = new Date()
): Promise<DeletionOverview> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, accountStatus: true },
  });
  if (!user) throw new DeletionError("USER_NOT_FOUND");

  const [open, outstanding] = await Promise.all([
    prisma.accountDeletionRequest.findFirst({
      where: { userId, status: { in: [...OPEN_STATUSES] } },
      orderBy: { requestedAt: "desc" },
    }),
    getOutstandingItems(userId, now, { mode: "preview" }),
  ]);

  return {
    accountStatus: user.accountStatus,
    canRequest:
      isEligibleRole(user.role) && user.accountStatus === "ACTIVE" && !open,
    request: open ? toView(open) : null,
    gracePeriodDays: DELETION_POLICY.gracePeriodDays,
    messageRetentionDays:
      DELETION_POLICY.categories.messageContent === "DELETE_LATER"
        ? DELETION_POLICY.messageRetentionDaysAfterDeletion
        : null,
    outstanding,
    deletes: DELETED_ITEMS,
    retains: retainedItems(),
  };
}
