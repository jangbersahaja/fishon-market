import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Booking CREATION must refuse (a) a user with a pending deletion request and
 * (b) a trip whose charter is switched off. Everything else is stubbed so each
 * test reaches the guard and stops there.
 */

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  userFindUnique: vi.fn(),
  userUpdate: vi.fn(),
  bookingCount: vi.fn(),
  getTripById: vi.fn(),
  getCharterById: vi.fn(),
  getCharterFlowType: vi.fn(),
  calculatePricing: vi.fn(),
  verifyGuestEmail: vi.fn(),
  findOrCreateGuestUser: vi.fn(),
}));

vi.mock("@/lib/auth/auth", () => ({ auth: m.auth }));
vi.mock("@/lib/database/prisma", () => ({
  prisma: {
    user: { findUnique: m.userFindUnique, update: m.userUpdate },
    booking: { count: m.bookingCount },
  },
}));
vi.mock("@/lib/services/trip-service", () => ({ getTripById: m.getTripById }));
vi.mock("@/lib/services/charter-service", () => ({
  getCharterById: m.getCharterById,
  getCharterFlowType: m.getCharterFlowType,
  getCharterApprovalTimeHours: vi.fn(),
}));
vi.mock("@/lib/services/pricing-service", () => ({
  calculatePricing: m.calculatePricing,
}));
vi.mock("@/lib/services/guest-user-service", () => ({
  verifyGuestEmail: m.verifyGuestEmail,
  findOrCreateGuestUser: m.findOrCreateGuestUser,
}));
// Heavy collaborators the routes import but these tests never reach.
vi.mock("@/lib/analytics-service", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/booking/booking-time", () => ({ calculateTimeSlots: vi.fn() }));
vi.mock("@/lib/booking/overlap", () => ({
  hasConflicts: vi.fn(),
  addDaysUTC: vi.fn(),
}));
vi.mock("@/lib/helpers/booking-helpers", () => ({
  getAdvanceBookingHours: () => 0,
  getMinimumBookableDate: () => new Date(0),
}));
vi.mock("@/lib/payment/payment-gateway", () => ({
  createPaymentIntent: vi.fn(),
  getPaymentFlow: vi.fn(),
}));
vi.mock("@/lib/services/email-service", () => ({
  sendBookingCreatedEmail: vi.fn(),
  sendBookingReceivedCaptainEmail: vi.fn(),
}));
vi.mock("@/lib/services/message-service", () => ({
  createConversation: vi.fn(),
  sendMessage: vi.fn(),
  unlockConversation: vi.fn(),
}));
vi.mock("@/lib/services/message-templates", () => ({
  bookingCreatedMessage: vi.fn(),
}));
vi.mock("@/lib/services/notification-service", () => ({
  createNotification: vi.fn(),
}));
vi.mock("@/lib/services/promo-service", () => ({ validatePromoCode: vi.fn() }));
vi.mock("@/lib/services/sms-service", () => ({
  sendCaptainBookingReceivedSMS: vi.fn(),
}));
vi.mock("@/lib/webhooks/webhook", () => ({ sendWithRetry: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { AccountPendingDeletionError } from "@/lib/account-deletion/guards";
import { POST as createPOST } from "../create/route";
import { POST as createGuestPOST } from "../create-guest/route";
import { POST as createManualPOST } from "../create-manual/route";
import { POST as verifyCodePOST } from "../verify-code/route";

const req = (body: unknown) =>
  new Request("http://localhost/api/bookings/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const bookingBody = {
  charterId: "c1",
  tripId: "t1",
  date: "2099-01-01",
  days: 1,
  adults: 1,
};

const pending = { id: "u1", email: "a@x.com", accountStatus: "PENDING_DELETION" };
const active = { id: "u1", email: "a@x.com", accountStatus: "ACTIVE" };
const switchedOffTrip = {
  id: "t1",
  tripType: "half",
  priceOverride: null,
  price: 100,
  charter: { id: "c1", name: "C", isActive: false },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.auth.mockResolvedValue({ user: { id: "u1", email: "a@x.com" } });
  m.bookingCount.mockResolvedValue(0);
  m.getCharterById.mockResolvedValue({ id: "c1" });
  m.getCharterFlowType.mockResolvedValue("MANUAL");
});

describe("create-manual", () => {
  it("403 ACCOUNT_PENDING_DELETION for a pending user, before any trip lookup or profile write", async () => {
    m.userFindUnique.mockResolvedValue(pending);
    const res = await createManualPOST(req({ ...bookingBody, phone: "012" }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("ACCOUNT_PENDING_DELETION");
    expect(m.getTripById).not.toHaveBeenCalled();
    expect(m.userUpdate).not.toHaveBeenCalled();
  });

  it("409 CHARTER_UNAVAILABLE for a switched-off charter, before pricing", async () => {
    m.userFindUnique.mockResolvedValue(active);
    m.getTripById.mockResolvedValue(switchedOffTrip);
    const res = await createManualPOST(req(bookingBody));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CHARTER_UNAVAILABLE");
    expect(m.calculatePricing).not.toHaveBeenCalled();
  });
});

describe("create (authenticated)", () => {
  it("403 ACCOUNT_PENDING_DELETION for a pending user, before any trip lookup", async () => {
    m.userFindUnique.mockResolvedValue(pending);
    const res = await createPOST(req({ ...bookingBody, paymentMethod: "CARD" }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("ACCOUNT_PENDING_DELETION");
    expect(m.getTripById).not.toHaveBeenCalled();
    expect(m.userUpdate).not.toHaveBeenCalled();
  });

  it("409 CHARTER_UNAVAILABLE for a switched-off charter", async () => {
    m.userFindUnique.mockResolvedValue(active);
    m.getTripById.mockResolvedValue(switchedOffTrip);
    const res = await createPOST(req({ ...bookingBody, paymentMethod: "CARD" }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CHARTER_UNAVAILABLE");
    expect(m.calculatePricing).not.toHaveBeenCalled();
  });
});

describe("create-guest", () => {
  const guestBody = {
    ...bookingBody,
    verifiedEmail: "a@x.com",
    verifiedUserId: "u1",
    firstName: "A",
    lastName: "B",
    phone: "012",
  };
  const guestRow = (status: string) => ({
    id: "u1",
    email: "a@x.com",
    role: "GUEST",
    emailVerified: new Date(),
    accountStatus: status,
  });

  it("403 for a guest with a pending deletion, and does not rewrite their profile", async () => {
    m.userFindUnique.mockResolvedValue(guestRow("PENDING_DELETION"));
    const res = await createGuestPOST(req(guestBody));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("ACCOUNT_PENDING_DELETION");
    expect(m.userUpdate).not.toHaveBeenCalled();
    expect(m.getTripById).not.toHaveBeenCalled();
  });

  it("409 CHARTER_UNAVAILABLE for a switched-off charter", async () => {
    m.userFindUnique.mockResolvedValue(guestRow("ACTIVE"));
    m.getTripById.mockResolvedValue(switchedOffTrip);
    const res = await createGuestPOST(req(guestBody));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CHARTER_UNAVAILABLE");
  });
});

describe("verify-code (guest checkout)", () => {
  const body = {
    email: "a@x.com",
    code: "123456",
    firstName: "A",
    lastName: "B",
    phone: "012",
  };

  it("403 ACCOUNT_PENDING_DELETION when the email belongs to a pending account", async () => {
    m.verifyGuestEmail.mockResolvedValue({ email: "a@x.com", verified: true });
    m.findOrCreateGuestUser.mockRejectedValue(new AccountPendingDeletionError());
    const res = await verifyCodePOST(req(body));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("ACCOUNT_PENDING_DELETION");
    expect(m.userUpdate).not.toHaveBeenCalled();
  });
});
