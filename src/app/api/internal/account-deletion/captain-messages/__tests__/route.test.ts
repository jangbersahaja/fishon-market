import { beforeEach, describe, expect, it, vi } from "vitest";

const { updateMany } = vi.hoisted(() => ({ updateMany: vi.fn() }));
vi.mock("@/lib/database/prisma", () => ({
  prisma: { message: { updateMany } },
}));

import { POST } from "../route";

const post = (body: unknown, secret?: string) =>
  POST(
    new Request("http://localhost/x", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret ? { "x-captain-api-secret": secret } : {}),
      },
      body: JSON.stringify(body),
    })
  );

describe("captain-messages internal route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.CAPTAIN_API_SECRET = "cap-secret";
    updateMany.mockResolvedValue({ count: 4 });
  });

  it("401 without the shared secret, and writes nothing", async () => {
    expect((await post({ captainUserId: "c1" })).status).toBe(401);
    expect((await post({ captainUserId: "c1" }, "wrong")).status).toBe(401);
    expect((await post({ captainUserId: "c1" }, "cap-secret-x")).status).toBe(401);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("401 when the server has no secret configured, even for an empty header match", async () => {
    delete process.env.CAPTAIN_API_SECRET;
    expect((await post({ captainUserId: "c1" }, "cap-secret")).status).toBe(401);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("400 for a missing or unsafe captainUserId", async () => {
    for (const bad of [{}, { captainUserId: "" }, { captainUserId: 5 }, { captainUserId: "a'; drop" }, { captainUserId: "x".repeat(65) }]) {
      expect((await post(bad, "cap-secret")).status).toBe(400);
    }
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("only touches messages sent by that captain", async () => {
    const res = await post({ captainUserId: "c1" }, "cap-secret");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: 4 });
    expect(updateMany).toHaveBeenCalledWith({
      where: { senderType: "captain", senderId: "c1" },
      data: { senderName: "Deleted captain" },
    });
  });

  it("500 without details when the update fails", async () => {
    updateMany.mockRejectedValue(new Error("db secret"));
    const res = await post({ captainUserId: "c1" }, "cap-secret");
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });
});
