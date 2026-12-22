import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  validateTac: vi.fn(),
  compare: vi.fn(),
  assignPromo: vi.fn(),
  getPromo: vi.fn(),
  sendWelcome: vi.fn(),
}));

vi.mock("@/lib/database/prisma", () => ({
  prisma: { user: { findUnique: m.findUnique, update: m.update } },
}));
vi.mock("@next-auth/prisma-adapter", () => ({ PrismaAdapter: () => ({}) }));
vi.mock("next-auth/providers/credentials", () => ({
  default: (o: any) => ({ id: "credentials", ...o }),
}));
vi.mock("next-auth/providers/google", () => ({
  default: (o: any) => ({ id: "google", ...o }),
}));
vi.mock("bcryptjs", () => ({ default: { compare: m.compare } }));
vi.mock("@/lib/auth/tac", () => ({ validateTac: m.validateTac }));
vi.mock("@/lib/services/email-service", () => ({
  sendWelcomeEmail: m.sendWelcome,
}));
vi.mock("@/lib/services/promo-service", () => ({
  assignPromoCodeToUser: m.assignPromo,
  getPromoCodeByCode: m.getPromo,
}));

import { authOptions } from "../auth-options";
import { SESSION_RECHECK_MS } from "../session-guard";

const credentials = (authOptions.providers as any[]).find(
  (p) => p.id === "credentials"
);
const authorize = credentials.authorize as (c: any) => Promise<any>;
const cb = authOptions.callbacks as any;

const dbUser = (over: Record<string, unknown> = {}) => ({
  id: "u1",
  email: "a@x.com",
  name: "A",
  passwordHash: "hash",
  emailVerified: new Date(),
  role: "ANGLER",
  accountStatus: "ACTIVE",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  m.getPromo.mockResolvedValue(null);
});

describe("credentials authorize", () => {
  it("rejects a DELETED account without consuming a TAC code", async () => {
    m.findUnique.mockResolvedValue(dbUser({ accountStatus: "DELETED" }));
    expect(await authorize({ email: "a@x.com", password: "pw" })).toBeNull();
    expect(m.validateTac).not.toHaveBeenCalled();
    expect(m.compare).not.toHaveBeenCalled();
  });

  it("lets a PENDING_DELETION account sign in (so it can cancel)", async () => {
    m.findUnique.mockResolvedValue(dbUser({ accountStatus: "PENDING_DELETION" }));
    m.validateTac.mockResolvedValue(false);
    m.compare.mockResolvedValue(true);
    const r = await authorize({ email: "a@x.com", password: "pw" });
    expect(r).toMatchObject({ id: "u1", email: "a@x.com" });
  });

  it("selects accountStatus from the database", async () => {
    m.findUnique.mockResolvedValue(null);
    await authorize({ email: "a@x.com", password: "pw" });
    expect(m.findUnique.mock.calls[0][0].select.accountStatus).toBe(true);
  });

  it("still accepts an ACTIVE account with a valid TAC", async () => {
    m.findUnique.mockResolvedValue(dbUser({ passwordHash: null }));
    m.validateTac.mockResolvedValue(true);
    expect(await authorize({ email: "a@x.com", password: "123456" })).toMatchObject(
      { id: "u1" }
    );
  });

  it("returns null for an unknown user", async () => {
    m.findUnique.mockResolvedValue(null);
    expect(await authorize({ email: "a@x.com", password: "pw" })).toBeNull();
  });
});

describe("signIn (Google)", () => {
  const google = { provider: "google" };
  const u = { email: "A@X.com", name: "A", image: null };

  it("refuses a DELETED account", async () => {
    m.findUnique.mockResolvedValue({ id: "u1", role: "ANGLER", accountStatus: "DELETED" });
    expect(await cb.signIn({ user: u, account: google })).toBe(false);
    expect(m.update).not.toHaveBeenCalled();
  });

  it("does not upgrade a GUEST whose deletion is pending, but still signs in", async () => {
    m.findUnique.mockResolvedValue({
      id: "u1",
      role: "GUEST",
      accountStatus: "PENDING_DELETION",
    });
    expect(await cb.signIn({ user: u, account: google })).toBe(true);
    expect(m.update).not.toHaveBeenCalled();
  });

  it("still upgrades an ACTIVE GUEST to ANGLER", async () => {
    m.findUnique.mockResolvedValue({ id: "u1", role: "GUEST", accountStatus: "ACTIVE" });
    expect(await cb.signIn({ user: u, account: google })).toBe(true);
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "u1" },
        data: expect.objectContaining({ role: "ANGLER" }),
      })
    );
  });

  it("signs in a normal ANGLER without changes", async () => {
    m.findUnique.mockResolvedValue({ id: "u1", role: "ANGLER", accountStatus: "ACTIVE" });
    expect(await cb.signIn({ user: u, account: google })).toBe(true);
    expect(m.update).not.toHaveBeenCalled();
  });

  it("ignores other providers", async () => {
    expect(
      await cb.signIn({ user: u, account: { provider: "credentials" } })
    ).toBe(true);
    expect(m.findUnique).not.toHaveBeenCalled();
  });
});

describe("jwt callback", () => {
  it("stamps session claims on sign-in", async () => {
    m.findUnique.mockResolvedValue({
      id: "u1",
      role: "ANGLER",
      image: null,
      phone: null,
      accountStatus: "ACTIVE",
      sessionVersion: 2,
    });
    const token = await cb.jwt({
      token: {},
      user: { id: "u1", email: "a@x.com" },
    });
    expect(token).toMatchObject({ id: "u1", sv: 2, st: "ACTIVE" });
    expect(typeof token.checkedAt).toBe("number");
    expect(token.revoked).toBeUndefined();
  });

  it("revokes a token for a DELETED user at sign-in", async () => {
    m.findUnique.mockResolvedValue({
      id: "u1",
      role: "ANGLER",
      image: null,
      phone: null,
      accountStatus: "DELETED",
      sessionVersion: 1,
    });
    const token = await cb.jwt({ token: {}, user: { id: "u1", email: "a@x.com" } });
    expect(token.revoked).toBe(true);
  });

  it("makes no database read for a recently checked token", async () => {
    const token = { id: "u1", sv: 0, st: "ACTIVE", checkedAt: Date.now() };
    await cb.jwt({ token });
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it("revokes a stale token whose sessionVersion changed", async () => {
    m.findUnique.mockResolvedValue({ accountStatus: "ACTIVE", sessionVersion: 9 });
    const token = {
      id: "u1",
      sv: 0,
      st: "ACTIVE",
      checkedAt: Date.now() - SESSION_RECHECK_MS - 1,
    };
    const out = await cb.jwt({ token });
    expect(out.revoked).toBe(true);
  });
});

describe("session callback", () => {
  const session = {
    user: { name: "A", email: "a@x.com" },
    expires: "2027-01-01T00:00:00.000Z",
  };

  it("returns a session without a user when the token is revoked", async () => {
    const out = await cb.session({ session, token: { id: "u1", revoked: true } });
    expect(out.user).toBeUndefined();
    expect(out.revoked).toBe(true);
    expect(out.expires).toBe(session.expires);
  });

  it("exposes id, role and accountStatus for a normal token", async () => {
    const out = await cb.session({
      session: { ...session, user: { ...session.user } },
      token: { id: "u1", role: "ANGLER", st: "PENDING_DELETION" },
    });
    expect(out.user).toMatchObject({
      id: "u1",
      role: "ANGLER",
      accountStatus: "PENDING_DELETION",
    });
  });

  it("defaults accountStatus to ACTIVE for tokens issued before this feature", async () => {
    const out = await cb.session({
      session: { ...session, user: { ...session.user } },
      token: { id: "u1", role: "ANGLER" },
    });
    expect(out.user.accountStatus).toBe("ACTIVE");
  });
});
