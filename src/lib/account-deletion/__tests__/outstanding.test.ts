import { beforeEach, describe, expect, it, vi } from "vitest";

const { bookingCount, sessionCount } = vi.hoisted(() => ({
  bookingCount: vi.fn(),
  sessionCount: vi.fn(),
}));

vi.mock("@/lib/database/prisma", () => ({
  prisma: {
    booking: { count: bookingCount },
    paymentSession: { count: sessionCount },
  },
}));

import { DELETION_POLICY, type DeletionPolicy } from "../policy";
import {
  OPEN_BOOKING_STATUSES,
  OPEN_REFUND_STATUSES,
  getOutstandingItems,
} from "../outstanding";

const NOW = new Date("2026-12-08T00:00:00.000Z");
const withHold = (n: number | null): DeletionPolicy => ({
  ...DELETION_POLICY,
  postCompletionHoldDays: n,
});

/** Route booking.count by which filter it was called with. */
function counts(c: { active?: number; refund?: number; completed?: number }) {
  bookingCount.mockImplementation(async ({ where }: { where: any }) => {
    if (where.status?.in) return c.active ?? 0;
    if (where.refundStatus) return c.refund ?? 0;
    if (where.status === "COMPLETED") return c.completed ?? 0;
    return 0;
  });
}

describe("getOutstandingItems", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionCount.mockResolvedValue(0);
    counts({});
  });

  it("returns nothing for an account with no open items", async () => {
    expect(await getOutstandingItems("u1", NOW)).toEqual({
      codes: [],
      counts: {},
    });
  });

  it("flags ACTIVE_BOOKINGS and queries exactly the open statuses", async () => {
    counts({ active: 2 });
    const r = await getOutstandingItems("u1", NOW);
    expect(r.codes).toEqual(["ACTIVE_BOOKINGS"]);
    expect(r.counts).toEqual({ ACTIVE_BOOKINGS: 2 });
    expect(bookingCount).toHaveBeenCalledWith({
      where: { userId: "u1", status: { in: [...OPEN_BOOKING_STATUSES] } },
    });
    expect([...OPEN_BOOKING_STATUSES]).toEqual([
      "PENDING",
      "AWAITING_PAYMENT",
      "PAYMENT_AUTHORIZED",
      "PAID",
      "UNDER_REVIEW",
    ]);
  });

  it("does not count final statuses as active", () => {
    for (const s of ["COMPLETED", "REJECTED", "CANCELLED", "EXPIRED"]) {
      expect((OPEN_BOOKING_STATUSES as readonly string[]).includes(s)).toBe(false);
    }
  });

  it("flags REFUND_IN_PROGRESS for pending, processing and failed refunds", async () => {
    counts({ refund: 1 });
    const r = await getOutstandingItems("u1", NOW);
    expect(r.codes).toEqual(["REFUND_IN_PROGRESS"]);
    expect(bookingCount).toHaveBeenCalledWith({
      where: { userId: "u1", refundStatus: { in: [...OPEN_REFUND_STATUSES] } },
    });
    expect([...OPEN_REFUND_STATUSES]).toEqual(["PENDING", "PROCESSING", "FAILED"]);
  });

  it("flags PAYMENT_SESSION_OPEN only for pending, unexpired sessions", async () => {
    sessionCount.mockResolvedValue(1);
    const r = await getOutstandingItems("u1", NOW);
    expect(r.codes).toEqual(["PAYMENT_SESSION_OPEN"]);
    expect(sessionCount).toHaveBeenCalledWith({
      where: { userId: "u1", status: "PENDING", expiresAt: { gt: NOW } },
    });
  });

  it("flags POST_TRIP_HOLD for bookings completed inside the hold window", async () => {
    counts({ completed: 3 });
    const r = await getOutstandingItems("u1", NOW, { policy: withHold(14) });
    expect(r.codes).toEqual(["POST_TRIP_HOLD"]);
    expect(r.counts.POST_TRIP_HOLD).toBe(3);
    const call = bookingCount.mock.calls.find(
      ([a]) => a.where.status === "COMPLETED"
    )![0];
    expect(call.where.updatedAt.gt.toISOString()).toBe(
      "2026-11-24T00:00:00.000Z"
    );
  });

  it("with an undecided hold (null): preview does not count completed bookings", async () => {
    counts({ completed: 5 });
    const r = await getOutstandingItems("u1", NOW, {
      mode: "preview",
      policy: withHold(null),
    });
    expect(r.codes).toEqual([]);
    expect(
      bookingCount.mock.calls.some(([a]) => a.where.status === "COMPLETED")
    ).toBe(false);
  });

  it("with an undecided hold (null): purge blocks any account with completed bookings", async () => {
    counts({ completed: 5 });
    const r = await getOutstandingItems("u1", NOW, {
      mode: "purge",
      policy: withHold(null),
    });
    expect(r.codes).toEqual(["POST_TRIP_HOLD"]);
  });

  it("with an undecided hold (null): purge does not block an account with none", async () => {
    counts({ completed: 0 });
    const r = await getOutstandingItems("u1", NOW, {
      mode: "purge",
      policy: withHold(null),
    });
    expect(r.codes).toEqual([]);
  });

  it("reports several items together, in a stable order", async () => {
    counts({ active: 1, refund: 2, completed: 1 });
    sessionCount.mockResolvedValue(1);
    const r = await getOutstandingItems("u1", NOW, { policy: withHold(7) });
    expect(r.codes).toEqual([
      "ACTIVE_BOOKINGS",
      "REFUND_IN_PROGRESS",
      "PAYMENT_SESSION_OPEN",
      "POST_TRIP_HOLD",
    ]);
  });

  it("returns no personal data, only codes and counts", async () => {
    counts({ active: 1 });
    const r = await getOutstandingItems("u1", NOW);
    expect(Object.keys(r).sort()).toEqual(["codes", "counts"]);
  });
});
