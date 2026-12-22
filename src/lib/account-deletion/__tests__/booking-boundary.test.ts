import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * R4.2 / R4.3: a pending deletion pauses NEW bookings only. Flows for bookings
 * that already exist (pay, cancel, approve, payment callbacks, reviews) must
 * keep working, so they must not use the creation guards.
 *
 * This is a source-level check on purpose: those routes pull in large
 * dependency graphs, and what we need to pin down is the boundary itself. If
 * someone adds the guard to one of them, this fails and explains why.
 */
const SRC = join(process.cwd(), "src");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");
const GUARDS = "@/lib/account-deletion/guards";

describe("creation routes use the account guard", () => {
  it.each([
    "app/api/bookings/create/route.ts",
    "app/api/bookings/create-manual/route.ts",
    "app/api/bookings/create-guest/route.ts",
  ])("%s calls checkAccountActive and the charter check", (file) => {
    const src = read(file);
    expect(src).toContain(GUARDS);
    expect(src).toContain("checkAccountActive(");
    expect(src).toContain("trip.charter.isActive === false");
  });

  it("guest sign-up path throws the pending-deletion error", () => {
    expect(read("lib/services/guest-user-service.ts")).toContain(
      "AccountPendingDeletionError"
    );
    expect(read("app/api/bookings/verify-code/route.ts")).toContain(
      "pendingDeletionResponse"
    );
  });
});

describe("flows for existing bookings are NOT blocked by a pending deletion", () => {
  it.each([
    "app/api/bookings/pay/route.ts",
    "app/api/bookings/cancel/route.ts",
    "app/api/bookings/approve/route.ts",
    "app/api/bookings/reject/route.ts",
    "app/api/bookings/acknowledge/route.ts",
    "app/api/bookings/reschedule/route.ts",
    "app/api/payment/callback/route.ts",
    "app/api/payment/senangpay-callback/route.ts",
    "app/api/account/reviews/route.ts",
  ])("%s does not import the account guard", (file) => {
    const src = read(file);
    expect(src).not.toContain(GUARDS);
    expect(src).not.toContain("checkAccountActive");
    expect(src).not.toContain("ACCOUNT_PENDING_DELETION");
  });
});
