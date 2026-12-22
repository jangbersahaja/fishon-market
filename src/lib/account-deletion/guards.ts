import { prisma } from "@/lib/database/prisma";
import { NextResponse } from "next/server";

/**
 * Booking guards for account deletion (requirements R4).
 *
 * A user with a pending deletion request keeps their existing bookings, but
 * cannot start new ones. These helpers return a ready-made 403/409 response so
 * a route can `return` it, or null when the booking may proceed.
 */

export const ACCOUNT_PENDING_DELETION = "ACCOUNT_PENDING_DELETION";
export const ACCOUNT_NOT_ACTIVE = "ACCOUNT_NOT_ACTIVE";
export const CHARTER_UNAVAILABLE = "CHARTER_UNAVAILABLE";

/** Thrown by services (not routes) that cannot return a response directly. */
export class AccountPendingDeletionError extends Error {
  readonly code = ACCOUNT_PENDING_DELETION;
  constructor() {
    super("Account has a pending deletion request");
    this.name = "AccountPendingDeletionError";
  }
}

export function pendingDeletionResponse() {
  return NextResponse.json(
    {
      error:
        "Your account has a pending deletion request, so new bookings are paused. Cancel the request in your account settings to book again.",
      code: ACCOUNT_PENDING_DELETION,
    },
    { status: 403 }
  );
}

export function accountNotActiveResponse() {
  return NextResponse.json(
    { error: "This account is no longer active.", code: ACCOUNT_NOT_ACTIVE },
    { status: 403 }
  );
}

export function charterUnavailableResponse() {
  return NextResponse.json(
    {
      error: "This charter is not accepting bookings right now.",
      code: CHARTER_UNAVAILABLE,
    },
    { status: 409 }
  );
}

/**
 * null when the account can book; otherwise the response to return.
 *
 * Only an explicit PENDING_DELETION or DELETED blocks. An unknown user, a
 * missing status (older rows or test doubles) or a lookup error lets the route
 * carry on: the route's own user checks and database calls still apply, and a
 * failed read here must not take bookings down.
 */
export async function checkAccountActive(
  userId: string
): Promise<NextResponse | null> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { accountStatus: true },
    });
    if (user?.accountStatus === "PENDING_DELETION") {
      return pendingDeletionResponse();
    }
    if (user?.accountStatus === "DELETED") {
      return accountNotActiveResponse();
    }
  } catch (error) {
    console.error(
      "[account-deletion] account status check failed:",
      error instanceof Error ? error.name : "unknown"
    );
  }
  return null;
}
