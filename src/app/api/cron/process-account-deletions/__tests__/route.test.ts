import { beforeEach, describe, expect, it, vi } from "vitest";

const { processAccountDeletions } = vi.hoisted(() => ({
  processAccountDeletions: vi.fn(),
}));
vi.mock("@/lib/account-deletion/worker", () => ({ processAccountDeletions }));

import { GET, POST } from "../route";

const call = (handler: (r: Request) => Promise<Response>, auth?: string) =>
  handler(
    new Request("http://localhost/api/cron/process-account-deletions", {
      headers: auth ? { authorization: auth } : {},
    })
  );

describe("account deletion cron route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.CRON_SECRET = "s3cret";
  });

  it("500 when CRON_SECRET is not configured, and never runs the worker", async () => {
    delete process.env.CRON_SECRET;
    expect((await call(GET, "Bearer anything")).status).toBe(500);
    expect(processAccountDeletions).not.toHaveBeenCalled();
  });

  it("401 without the right bearer token", async () => {
    expect((await call(GET)).status).toBe(401);
    expect((await call(GET, "Bearer wrong")).status).toBe(401);
    expect((await call(POST, "s3cret")).status).toBe(401);
    expect(processAccountDeletions).not.toHaveBeenCalled();
  });

  it("runs the worker for Vercel Cron (GET) and for a manual trigger (POST)", async () => {
    processAccountDeletions.mockResolvedValue({ completed: 1, dryRun: false });
    for (const handler of [GET, POST]) {
      const res = await call(handler, "Bearer s3cret");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true, completed: 1, dryRun: false });
    }
    expect(processAccountDeletions).toHaveBeenCalledTimes(2);
  });

  it("500 without leaking details when the worker throws", async () => {
    processAccountDeletions.mockRejectedValue(new Error("secret a@x.com"));
    const res = await call(GET, "Bearer s3cret");
    expect(res.status).toBe(500);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain("secret");
    expect(text).not.toContain("a@x.com");
  });
});
