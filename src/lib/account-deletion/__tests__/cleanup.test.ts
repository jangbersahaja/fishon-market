import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  list: vi.fn(),
  del: vi.fn(),
  accountFindMany: vi.fn(),
}));

vi.mock("@vercel/blob", () => ({ list: m.list, del: m.del }));
vi.mock("@/lib/database/prisma", () => ({
  prisma: { account: { findMany: m.accountFindMany } },
}));

import {
  avatarPrefix,
  revokeGoogleTokensFor,
  runBlobCleanup,
} from "../cleanup";

describe("runBlobCleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.del.mockResolvedValue(undefined);
  });

  it("builds the avatar prefix from the user id", () => {
    expect(avatarPrefix("u1")).toBe("user-avatars/u1/");
  });

  it("deletes everything under a prefix across pages and returns null when done", async () => {
    m.list
      .mockResolvedValueOnce({ blobs: [{ url: "u/1" }, { url: "u/2" }], hasMore: true, cursor: "c1" })
      .mockResolvedValueOnce({ blobs: [{ url: "u/3" }], hasMore: false });
    const left = await runBlobCleanup({ blobPrefixes: ["user-avatars/u1/"] });
    expect(left).toBeNull();
    expect(m.list).toHaveBeenCalledTimes(2);
    expect(m.list.mock.calls[1][0]).toMatchObject({ prefix: "user-avatars/u1/", cursor: "c1" });
    const deleted = m.del.mock.calls.flatMap((c: any[]) => c[0]);
    expect(deleted).toEqual(["u/1", "u/2", "u/3"]);
  });

  it("deletes exact URLs once, even when listed twice", async () => {
    await runBlobCleanup({ blobUrls: ["a", "a", "b"] });
    expect(m.del.mock.calls.flatMap((c: any[]) => c[0])).toEqual(["a", "b"]);
  });

  it("returns what is left to retry when a delete fails, and never throws", async () => {
    m.del.mockRejectedValue(new Error("blob down"));
    const left = await runBlobCleanup({ blobUrls: ["a", "b"] });
    expect(left).toEqual({ blobUrls: ["a", "b"] });
  });

  it("keeps a prefix for retry when listing fails", async () => {
    m.list.mockRejectedValue(new Error("blob down"));
    const left = await runBlobCleanup({ blobPrefixes: ["user-avatars/u1/"] });
    expect(left).toEqual({ blobPrefixes: ["user-avatars/u1/"] });
  });

  it("keeps a prefix for retry when some of its files fail to delete", async () => {
    m.list.mockResolvedValue({ blobs: [{ url: "u/1" }], hasMore: false });
    m.del.mockRejectedValue(new Error("nope"));
    const left = await runBlobCleanup({ blobPrefixes: ["p/"] });
    expect(left).toEqual({ blobPrefixes: ["p/"] });
  });

  it("does nothing, and returns null, when there is nothing to do", async () => {
    expect(await runBlobCleanup({})).toBeNull();
    expect(m.del).not.toHaveBeenCalled();
  });
});

describe("revokeGoogleTokensFor", () => {
  beforeEach(() => vi.clearAllMocks());

  it("revokes refresh and access tokens and counts the successes", async () => {
    m.accountFindMany.mockResolvedValue([{ access_token: "AT", refresh_token: "RT" }]);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    expect(await revokeGoogleTokensFor("u1")).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("https://oauth2.googleapis.com/revoke");
    expect(m.accountFindMany).toHaveBeenCalledWith({
      where: { userId: "u1", provider: "google" },
      select: { access_token: true, refresh_token: true },
    });
    vi.unstubAllGlobals();
  });

  it("skips missing tokens and survives network errors", async () => {
    m.accountFindMany.mockResolvedValue([{ access_token: null, refresh_token: "RT" }]);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await revokeGoogleTokensFor("u1")).toBe(0);
    vi.unstubAllGlobals();
  });

  it("does nothing for an account with no Google link", async () => {
    m.accountFindMany.mockResolvedValue([]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await revokeGoogleTokensFor("u1")).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
