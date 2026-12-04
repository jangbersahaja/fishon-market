import { beforeEach, describe, expect, it, vi } from "vitest";

const { count, create, sendVerificationCode } = vi.hoisted(() => ({
  count: vi.fn(),
  create: vi.fn(),
  sendVerificationCode: vi.fn(),
}));

vi.mock("@/lib/database/prisma", () => ({
  prisma: { verificationCode: { count, create } },
}));
vi.mock("@/lib/services/email-service", () => ({ sendVerificationCode }));

import { POST } from "../verify-guest/route";

function req(body: unknown) {
  return new Request("http://localhost/api/bookings/verify-guest", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("POST /api/bookings/verify-guest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    count.mockResolvedValue(0);
    create.mockResolvedValue({});
  });

  it("awaits the email send before responding", async () => {
    let finished = false;
    sendVerificationCode.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      finished = true;
    });

    const res = await POST(req({ email: "a@b.com", firstName: "Ann" }));

    expect(finished).toBe(true);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(typeof json.sentAt).toBe("number");
    expect(typeof json.expiresAt).toBe("number");
    expect(json.message).toBeTruthy();
    expect(sendVerificationCode).toHaveBeenCalledWith(
      expect.objectContaining({ to: "a@b.com", purpose: "guest_booking" })
    );
  });

  it("returns 500 when sending the email throws", async () => {
    sendVerificationCode.mockRejectedValue(new Error("resend + smtp failed"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(req({ email: "a@b.com" }));

    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/couldn't send/i);
  });

  it("returns 429 after 3 attempts in 15 minutes", async () => {
    count.mockResolvedValue(3);
    const res = await POST(req({ email: "a@b.com" }));
    expect(res.status).toBe(429);
    expect(sendVerificationCode).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid email", async () => {
    const res = await POST(req({ email: "nope" }));
    expect(res.status).toBe(400);
  });
});
