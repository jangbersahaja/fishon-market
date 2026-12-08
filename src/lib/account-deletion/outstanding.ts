import { prisma } from "@/lib/database/prisma";
import { DELETION_POLICY, type DeletionPolicy } from "./policy";

/**
 * Items that must be resolved before an account can be purged (R6.3).
 * One function serves the preview, the emails and the worker.
 * Returns codes and counts only: never personal data.
 */
export type OutstandingCode =
  | "ACTIVE_BOOKINGS"
  | "REFUND_IN_PROGRESS"
  | "PAYMENT_SESSION_OPEN"
  | "POST_TRIP_HOLD";

export interface OutstandingItems {
  codes: OutstandingCode[];
  counts: Partial<Record<OutstandingCode, number>>;
}

/** Statuses that are not final: the trip, payment or approval is still open. */
export const OPEN_BOOKING_STATUSES = [
  "PENDING",
  "AWAITING_PAYMENT",
  "PAYMENT_AUTHORIZED",
  "PAID",
  "UNDER_REVIEW",
] as const;

export const OPEN_REFUND_STATUSES = ["PENDING", "PROCESSING", "FAILED"] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface OutstandingOptions {
  /**
   * "preview": an undecided hold period (null) is not counted, so the user is
   * not shown a blocker nobody can define yet.
   * "purge": an undecided hold period blocks any account that has completed
   * bookings, because we cannot say the hold has passed.
   */
  mode?: "preview" | "purge";
  policy?: DeletionPolicy;
}

export async function getOutstandingItems(
  userId: string,
  now: Date = new Date(),
  options: OutstandingOptions = {}
): Promise<OutstandingItems> {
  const mode = options.mode ?? "preview";
  const policy = options.policy ?? DELETION_POLICY;
  const hold = policy.postCompletionHoldDays;

  const holdWhere =
    hold === null
      ? mode === "purge"
        ? { userId, status: "COMPLETED" as const } // window unknown: block
        : null
      : {
          userId,
          status: "COMPLETED" as const,
          // updatedAt is set when the status job marks the booking COMPLETED.
          // Later edits move it forward too, which only makes the hold longer.
          updatedAt: { gt: new Date(now.getTime() - hold * DAY_MS) },
        };

  const [active, refunds, sessions, postTrip] = await Promise.all([
    prisma.booking.count({
      where: { userId, status: { in: [...OPEN_BOOKING_STATUSES] } },
    }),
    prisma.booking.count({
      where: { userId, refundStatus: { in: [...OPEN_REFUND_STATUSES] } },
    }),
    prisma.paymentSession.count({
      where: { userId, status: "PENDING", expiresAt: { gt: now } },
    }),
    holdWhere ? prisma.booking.count({ where: holdWhere }) : Promise.resolve(0),
  ]);

  const counts: OutstandingItems["counts"] = {};
  const codes: OutstandingCode[] = [];
  const add = (code: OutstandingCode, n: number) => {
    if (n > 0) {
      counts[code] = n;
      codes.push(code);
    }
  };
  add("ACTIVE_BOOKINGS", active);
  add("REFUND_IN_PROGRESS", refunds);
  add("PAYMENT_SESSION_OPEN", sessions);
  add("POST_TRIP_HOLD", postTrip);

  return { codes, counts };
}
