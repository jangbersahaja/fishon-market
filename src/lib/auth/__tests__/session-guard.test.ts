import { beforeEach, describe, expect, it, vi } from "vitest";

const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock("@/lib/database/prisma", () => ({
  prisma: { user: { findUnique } },
}));

import {
  SESSION_RECHECK_MS,
  applySessionGuard,
  stampSessionClaims,
  type GuardClaims,
} from "../session-guard";

const T0 = 1_800_000_000_000;

describe("stampSessionClaims", () => {
  it("records version, status and check time", () => {
    const t: GuardClaims = {};
    stampSessionClaims(t, { accountStatus: "ACTIVE", sessionVersion: 3 }, T0);
    expect(t).toEqual({ sv: 3, st: "ACTIVE", checkedAt: T0 });
  });

  it("keeps a PENDING_DELETION session alive so the user can cancel", () => {
    const t: GuardClaims = {};
    stampSessionClaims(t, { accountStatus: "PENDING_DELETION", sessionVersion: 0 }, T0);
    expect(t.revoked).toBeUndefined();
    expect(t.st).toBe("PENDING_DELETION");
  });

  it("revokes a DELETED account immediately", () => {
    const t: GuardClaims = {};
    stampSessionClaims(t, { accountStatus: "DELETED", sessionVersion: 1 }, T0);
    expect(t.revoked).toBe(true);
  });
});

describe("applySessionGuard", () => {
  beforeEach(() => vi.clearAllMocks());

  const fresh = (over: Partial<GuardClaims> = {}): GuardClaims => ({
    id: "u1",
    sv: 0,
    st: "ACTIVE",
    checkedAt: T0,
    ...over,
  });

  it("does not read the database inside the 5-minute window", async () => {
    const t = await applySessionGuard(fresh(), T0 + SESSION_RECHECK_MS - 1);
    expect(findUnique).not.toHaveBeenCalled();
    expect(t.revoked).toBeUndefined();
  });

  it("re-checks once the window has passed and refreshes the stamp", async () => {
    findUnique.mockResolvedValue({ accountStatus: "ACTIVE", sessionVersion: 0 });
    const now = T0 + SESSION_RECHECK_MS;
    const t = await applySessionGuard(fresh(), now);
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: "u1" },
      select: { accountStatus: true, sessionVersion: true },
    });
    expect(t.checkedAt).toBe(now);
    expect(t.revoked).toBeUndefined();
  });

  it("revokes when the account was deleted", async () => {
    findUnique.mockResolvedValue({ accountStatus: "DELETED", sessionVersion: 0 });
    const t = await applySessionGuard(fresh(), T0 + SESSION_RECHECK_MS);
    expect(t.revoked).toBe(true);
  });

  it("revokes when the user row no longer exists (hard delete)", async () => {
    findUnique.mockResolvedValue(null);
    const t = await applySessionGuard(fresh(), T0 + SESSION_RECHECK_MS);
    expect(t.revoked).toBe(true);
  });

  it("revokes when sessionVersion changed", async () => {
    findUnique.mockResolvedValue({ accountStatus: "ACTIVE", sessionVersion: 1 });
    const t = await applySessionGuard(fresh({ sv: 0 }), T0 + SESSION_RECHECK_MS);
    expect(t.revoked).toBe(true);
  });

  it("keeps a PENDING_DELETION session and updates its status", async () => {
    findUnique.mockResolvedValue({
      accountStatus: "PENDING_DELETION",
      sessionVersion: 0,
    });
    const t = await applySessionGuard(fresh(), T0 + SESSION_RECHECK_MS);
    expect(t.revoked).toBeUndefined();
    expect(t.st).toBe("PENDING_DELETION");
  });

  it("adopts the current version for tokens issued before this feature", async () => {
    findUnique.mockResolvedValue({ accountStatus: "ACTIVE", sessionVersion: 4 });
    const old: GuardClaims = { id: "u1" }; // no sv, no checkedAt
    const t = await applySessionGuard(old, T0);
    expect(findUnique).toHaveBeenCalledTimes(1); // checkedAt missing => check now
    expect(t.revoked).toBeUndefined();
    expect(t.sv).toBe(4);
  });

  it("fails open on a database error, without moving the check time", async () => {
    findUnique.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const t = await applySessionGuard(fresh(), T0 + SESSION_RECHECK_MS);
    expect(t.revoked).toBeUndefined();
    expect(t.checkedAt).toBe(T0);
  });

  it("ignores tokens that have no user id, and tokens already revoked", async () => {
    await applySessionGuard({} as GuardClaims, T0 + SESSION_RECHECK_MS);
    await applySessionGuard(
      fresh({ revoked: true }),
      T0 + SESSION_RECHECK_MS
    );
    expect(findUnique).not.toHaveBeenCalled();
  });
});
