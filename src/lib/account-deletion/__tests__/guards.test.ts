import { beforeEach, describe, expect, it, vi } from "vitest";

const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock("@/lib/database/prisma", () => ({ prisma: { user: { findUnique } } }));

import {
  AccountPendingDeletionError,
  charterUnavailableResponse,
  checkAccountActive,
} from "../guards";

describe("checkAccountActive", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns null for an ACTIVE account", async () => {
    findUnique.mockResolvedValue({ accountStatus: "ACTIVE" });
    expect(await checkAccountActive("u1")).toBeNull();
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: "u1" },
      select: { accountStatus: true },
    });
  });

  it("blocks PENDING_DELETION with 403 ACCOUNT_PENDING_DELETION", async () => {
    findUnique.mockResolvedValue({ accountStatus: "PENDING_DELETION" });
    const res = await checkAccountActive("u1");
    expect(res?.status).toBe(403);
    const body = await res!.json();
    expect(body.code).toBe("ACCOUNT_PENDING_DELETION");
    expect(body.error).toMatch(/pending deletion/i);
  });

  it("blocks DELETED with 403 ACCOUNT_NOT_ACTIVE", async () => {
    findUnique.mockResolvedValue({ accountStatus: "DELETED" });
    const res = await checkAccountActive("u1");
    expect(res?.status).toBe(403);
    expect((await res!.json()).code).toBe("ACCOUNT_NOT_ACTIVE");
  });

  it("lets the route continue for an unknown user or a missing status", async () => {
    findUnique.mockResolvedValue(null);
    expect(await checkAccountActive("u1")).toBeNull();
    findUnique.mockResolvedValue({});
    expect(await checkAccountActive("u1")).toBeNull();
  });

  it("does not take bookings down when the lookup fails", async () => {
    findUnique.mockRejectedValue(new Error("db down"));
    expect(await checkAccountActive("u1")).toBeNull();
  });
});

describe("charterUnavailableResponse", () => {
  it("is a 409 with a stable code", async () => {
    const res = charterUnavailableResponse();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CHARTER_UNAVAILABLE");
  });
});

describe("AccountPendingDeletionError", () => {
  it("carries the stable code", () => {
    const e = new AccountPendingDeletionError();
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe("ACCOUNT_PENDING_DELETION");
  });
});
