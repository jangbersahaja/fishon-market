import { beforeEach, describe, expect, it, vi } from "vitest";

const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));

vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/auth/auth-options", () => ({ authOptions: {} }));

import { auth } from "../auth";

describe("auth()", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the session for a signed-in user", async () => {
    const s = { user: { id: "u1" }, expires: "x" };
    getServerSession.mockResolvedValue(s);
    expect(await auth()).toBe(s);
  });

  it("returns null when signed out", async () => {
    getServerSession.mockResolvedValue(null);
    expect(await auth()).toBeNull();
  });

  it("returns null for a session revoked by account deletion", async () => {
    getServerSession.mockResolvedValue({ expires: "x", revoked: true });
    expect(await auth()).toBeNull();
  });
});
