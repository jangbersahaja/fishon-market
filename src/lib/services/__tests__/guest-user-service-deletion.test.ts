import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
}));

vi.mock("@/lib/database/prisma", () => ({
  prisma: { user: { findUnique: m.findUnique, update: m.update, create: m.create } },
}));
vi.mock("@/lib/services/email-service", () => ({
  sendVerificationCode: vi.fn(),
  sendWelcomeEmail: vi.fn(),
}));
vi.mock("@/lib/services/promo-service", () => ({
  assignPromoCodeToUser: vi.fn(),
  getPromoCodeByCode: vi.fn(),
}));

import { AccountPendingDeletionError } from "@/lib/account-deletion/guards";
import { findOrCreateGuestUser } from "../guest-user-service";

const input = {
  email: "Guest@Example.com",
  firstName: "G",
  lastName: "U",
  phone: "012",
};

const row = (over: Record<string, unknown> = {}) => ({
  id: "g1",
  email: "guest@example.com",
  role: "GUEST",
  emailVerified: null,
  accountStatus: "ACTIVE",
  ...over,
});

describe("findOrCreateGuestUser and account deletion", () => {
  beforeEach(() => vi.clearAllMocks());

  it("throws AccountPendingDeletionError for a pending GUEST and leaves the profile alone", async () => {
    m.findUnique.mockResolvedValue(row({ accountStatus: "PENDING_DELETION" }));
    await expect(findOrCreateGuestUser(input)).rejects.toBeInstanceOf(
      AccountPendingDeletionError
    );
    expect(m.update).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it("also reports pending deletion for a registered (non-guest) account, not 'sign in'", async () => {
    m.findUnique.mockResolvedValue(
      row({ role: "ANGLER", accountStatus: "PENDING_DELETION" })
    );
    await expect(findOrCreateGuestUser(input)).rejects.toBeInstanceOf(
      AccountPendingDeletionError
    );
  });

  it("still updates the profile of an ACTIVE guest", async () => {
    m.findUnique.mockResolvedValue(row());
    const r = await findOrCreateGuestUser(input);
    expect(r).toEqual({ id: "g1", email: "guest@example.com", role: "GUEST" });
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "g1" } })
    );
  });

  it("still returns null (sign in) for an ACTIVE registered account", async () => {
    m.findUnique.mockResolvedValue(row({ role: "ANGLER" }));
    expect(await findOrCreateGuestUser(input)).toBeNull();
  });

  it("still creates a new GUEST when the email is unknown", async () => {
    m.findUnique.mockResolvedValue(null);
    m.create.mockResolvedValue({ id: "g2", email: "guest@example.com", role: "GUEST" });
    const r = await findOrCreateGuestUser(input);
    expect(r?.id).toBe("g2");
    expect(m.create).toHaveBeenCalled();
  });

  it("selects accountStatus from the database", async () => {
    m.findUnique.mockResolvedValue(null);
    m.create.mockResolvedValue({ id: "g2", email: "x", role: "GUEST" });
    await findOrCreateGuestUser(input);
    expect(m.findUnique.mock.calls[0][0].select.accountStatus).toBe(true);
  });
});
