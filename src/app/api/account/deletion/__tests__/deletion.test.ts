import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  userFindUnique: vi.fn(),
  issueDeletionCode: vi.fn(),
  verifyDeletionCode: vi.fn(),
  sendDeletionCodeEmail: vi.fn(),
  sendDeletionRequestedEmail: vi.fn(),
  sendDeletionCancelledEmail: vi.fn(),
  getOutstandingItems: vi.fn(),
  findOpenRequest: vi.fn(),
  findRequestByKey: vi.fn(),
  getDeletionOverview: vi.fn(),
  requestDeletion: vi.fn(),
  cancelDeletion: vi.fn(),
}));

vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  connection: async () => {},
}));
vi.mock("@/lib/auth/auth", () => ({ auth: m.auth }));
vi.mock("@/lib/database/prisma", () => ({
  prisma: { user: { findUnique: m.userFindUnique } },
}));
vi.mock("@/lib/account-deletion/codes", () => ({
  CODE_TTL_MS: 10 * 60 * 1000,
  issueDeletionCode: m.issueDeletionCode,
  verifyDeletionCode: m.verifyDeletionCode,
}));
vi.mock("@/lib/account-deletion/emails", () => ({
  sendDeletionCodeEmail: m.sendDeletionCodeEmail,
  sendDeletionRequestedEmail: m.sendDeletionRequestedEmail,
  sendDeletionCancelledEmail: m.sendDeletionCancelledEmail,
}));
vi.mock("@/lib/account-deletion/outstanding", () => ({
  getOutstandingItems: m.getOutstandingItems,
}));
vi.mock("@/lib/account-deletion/service", () => ({
  isEligibleRole: (r: string) => r === "ANGLER" || r === "GUEST",
  findOpenRequest: m.findOpenRequest,
  findRequestByKey: m.findRequestByKey,
  getDeletionOverview: m.getDeletionOverview,
  requestDeletion: m.requestDeletion,
  cancelDeletion: m.cancelDeletion,
}));

import { DeletionError } from "@/lib/account-deletion/errors";
import { POST as cancelPOST } from "../cancel/route";
import { POST as codePOST } from "../code/route";
import { GET, POST } from "../route";

const KEY = "11111111-2222-3333-4444-555555555555";
const SCHEDULED = new Date("2027-01-07T00:00:00.000Z");
const VIEW = {
  id: "req1",
  status: "PENDING",
  requestedAt: new Date("2026-12-08T00:00:00.000Z"),
  scheduledFor: SCHEDULED,
  blockers: null,
};

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/account/deletion", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
const confirm = (over: Record<string, unknown> = {}, h: Record<string, string> = { "Idempotency-Key": KEY }) =>
  post({ code: "123456", confirmation: "DELETE", ...over }, h);

const signedIn = () => m.auth.mockResolvedValue({ user: { id: "u1" } });
const angler = (over: Record<string, unknown> = {}) =>
  m.userFindUnique.mockResolvedValue({
    email: "a@x.com",
    name: "Aida",
    role: "ANGLER",
    accountStatus: "ACTIVE",
    ...over,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.auth.mockResolvedValue(null);
  m.findOpenRequest.mockResolvedValue(null);
  m.findRequestByKey.mockResolvedValue(null);
  m.verifyDeletionCode.mockResolvedValue(undefined);
  m.sendDeletionCodeEmail.mockResolvedValue(undefined);
  m.issueDeletionCode.mockResolvedValue({
    code: "654321",
    sentAt: 1000,
    expiresAt: 601000,
  });
  m.requestDeletion.mockResolvedValue({ request: VIEW, replayed: false });
  m.sendDeletionRequestedEmail.mockResolvedValue(undefined);
  m.sendDeletionCancelledEmail.mockResolvedValue(undefined);
  m.getOutstandingItems.mockResolvedValue({ codes: [], counts: {} });
});

describe("GET /api/account/deletion", () => {
  it("401 when signed out", async () => {
    const res = await GET();
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("UNAUTHENTICATED");
    expect(m.getDeletionOverview).not.toHaveBeenCalled();
  });

  it("returns the overview, uncached", async () => {
    signedIn();
    m.getDeletionOverview.mockResolvedValue({ canRequest: true, gracePeriodDays: 30 });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ canRequest: true, gracePeriodDays: 30 });
    expect(m.getDeletionOverview).toHaveBeenCalledWith("u1");
  });
});

describe("POST /api/account/deletion/code", () => {
  it("401 when signed out", async () => {
    expect((await codePOST()).status).toBe(401);
    expect(m.issueDeletionCode).not.toHaveBeenCalled();
  });

  it("403 for an ADMIN, and issues no code", async () => {
    signedIn();
    angler({ role: "ADMIN" });
    const res = await codePOST();
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("ROLE_NOT_ELIGIBLE");
    expect(m.issueDeletionCode).not.toHaveBeenCalled();
  });

  it("409 with the existing request when one is already open", async () => {
    signedIn();
    angler();
    m.findOpenRequest.mockResolvedValue(VIEW);
    const res = await codePOST();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("DELETION_ALREADY_REQUESTED");
    expect(body.request.id).toBe("req1");
    expect(m.sendDeletionCodeEmail).not.toHaveBeenCalled();
  });

  it("409 when the account is not ACTIVE", async () => {
    signedIn();
    angler({ accountStatus: "DELETED" });
    expect((await codePOST()).status).toBe(409);
  });

  it("sends the email BEFORE responding, and never returns the code", async () => {
    signedIn();
    angler();
    let sent = false;
    m.sendDeletionCodeEmail.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      sent = true;
    });
    const res = await codePOST();
    expect(sent).toBe(true);
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain("654321");
    expect(JSON.parse(text)).toEqual({ sentAt: 1000, expiresAt: 601000 });
    expect(m.sendDeletionCodeEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "a@x.com",
        code: "654321",
        expiryMinutes: 10,
        userId: "u1",
      })
    );
  });

  it("500 EMAIL_SEND_FAILED when the email cannot be sent", async () => {
    signedIn();
    angler();
    m.sendDeletionCodeEmail.mockRejectedValue(new Error("resend + smtp failed"));
    const res = await codePOST();
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("EMAIL_SEND_FAILED");
  });

  it("429 when rate limited, with no email sent", async () => {
    signedIn();
    angler();
    m.issueDeletionCode.mockRejectedValue(new DeletionError("RATE_LIMITED"));
    const res = await codePOST();
    expect(res.status).toBe(429);
    expect(m.sendDeletionCodeEmail).not.toHaveBeenCalled();
  });
});

describe("POST /api/account/deletion", () => {
  it("401 when signed out", async () => {
    expect((await POST(confirm())).status).toBe(401);
  });

  it.each([
    ["missing", {}],
    ["too short", { "Idempotency-Key": "abc" }],
    ["unsafe characters", { "Idempotency-Key": "bad key with spaces!!" }],
  ])("400 IDEMPOTENCY_KEY_REQUIRED when the key is %s", async (_n, headers) => {
    signedIn();
    const res = await POST(confirm({}, headers));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("400 CONFIRMATION_REQUIRED unless the body says DELETE exactly", async () => {
    signedIn();
    for (const confirmation of ["delete", "yes", undefined]) {
      const res = await POST(confirm({ confirmation }));
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("CONFIRMATION_REQUIRED");
    }
    expect(m.verifyDeletionCode).not.toHaveBeenCalled();
  });

  it("answers a retry with the original result and does not use a new code", async () => {
    signedIn();
    m.findRequestByKey.mockResolvedValue(VIEW);
    const res = await POST(confirm());
    expect(res.status).toBe(202);
    expect((await res.json()).requestId).toBe("req1");
    expect(m.verifyDeletionCode).not.toHaveBeenCalled();
    expect(m.requestDeletion).not.toHaveBeenCalled();
  });

  it("403 for an ADMIN before spending the code", async () => {
    signedIn();
    angler({ role: "ADMIN" });
    const res = await POST(confirm());
    expect(res.status).toBe(403);
    expect(m.verifyDeletionCode).not.toHaveBeenCalled();
  });

  it("409 for an already-open request before spending the code", async () => {
    signedIn();
    angler();
    m.findOpenRequest.mockResolvedValue(VIEW);
    const res = await POST(confirm());
    expect(res.status).toBe(409);
    expect((await res.json()).request.id).toBe("req1");
    expect(m.verifyDeletionCode).not.toHaveBeenCalled();
  });

  it.each([
    ["CODE_INVALID", 401],
    ["CODE_EXPIRED", 401],
    ["RATE_LIMITED", 429],
    ["CODE_REQUIRED", 400],
  ] as const)("%s -> %i, and no request is created", async (code, status) => {
    signedIn();
    angler();
    m.verifyDeletionCode.mockRejectedValue(new DeletionError(code));
    const res = await POST(confirm());
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
    expect(m.requestDeletion).not.toHaveBeenCalled();
  });

  it("202 with the schedule when everything checks out", async () => {
    signedIn();
    angler();
    const res = await POST(confirm({ source: "MOBILE", reason: "leaving" }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({
      success: true,
      requestId: "req1",
      status: "PENDING",
      scheduledFor: SCHEDULED.toISOString(),
      restorableUntil: SCHEDULED.toISOString(),
    });
    expect(m.verifyDeletionCode).toHaveBeenCalledWith("a@x.com", "123456");
    expect(m.requestDeletion).toHaveBeenCalledWith({
      userId: "u1",
      idempotencyKey: KEY,
      source: "MOBILE",
      reason: "leaving",
    });
  });

  it("emails the confirmation BEFORE responding, with the date and any open items", async () => {
    signedIn();
    angler();
    m.getOutstandingItems.mockResolvedValue({
      codes: ["ACTIVE_BOOKINGS"],
      counts: { ACTIVE_BOOKINGS: 1 },
    });
    let sent = false;
    m.sendDeletionRequestedEmail.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      sent = true;
    });
    const res = await POST(confirm());
    expect(sent).toBe(true);
    expect(res.status).toBe(202);
    expect(m.sendDeletionRequestedEmail).toHaveBeenCalledWith({
      to: "a@x.com",
      userName: "Aida",
      scheduledFor: SCHEDULED,
      outstandingCodes: ["ACTIVE_BOOKINGS"],
      userId: "u1",
    });
    expect(m.getOutstandingItems).toHaveBeenCalledWith("u1", expect.any(Date), {
      mode: "preview",
    });
  });

  it("a failed confirmation email does not undo the request", async () => {
    signedIn();
    angler();
    m.sendDeletionRequestedEmail.mockRejectedValue(new Error("smtp down"));
    const res = await POST(confirm());
    expect(res.status).toBe(202);
    expect(m.requestDeletion).toHaveBeenCalled();
  });

  it("does not email again when the service reports a replay", async () => {
    signedIn();
    angler();
    m.requestDeletion.mockResolvedValue({ request: VIEW, replayed: true });
    const res = await POST(confirm());
    expect(res.status).toBe(202);
    expect(m.sendDeletionRequestedEmail).not.toHaveBeenCalled();
  });

  it("falls back to source WEB for an unknown source, and ignores a non-string reason", async () => {
    signedIn();
    angler();
    await POST(confirm({ source: "FAX", reason: 42 }));
    expect(m.requestDeletion).toHaveBeenCalledWith(
      expect.objectContaining({ source: "WEB", reason: null })
    );
  });

  it("is never cached", async () => {
    signedIn();
    angler();
    expect((await POST(confirm())).headers.get("cache-control")).toBe("no-store");
  });

  it("500 INTERNAL_ERROR for an unexpected failure, without leaking details", async () => {
    signedIn();
    angler();
    m.requestDeletion.mockRejectedValue(new Error("secret db detail a@x.com"));
    const res = await POST(confirm());
    expect(res.status).toBe(500);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("INTERNAL_ERROR");
    expect(text).not.toContain("a@x.com");
    expect(text).not.toContain("secret");
  });

  it("surfaces a service conflict (race) as 409", async () => {
    signedIn();
    angler();
    m.requestDeletion.mockRejectedValue(
      new DeletionError("DELETION_ALREADY_REQUESTED", { request: VIEW })
    );
    const res = await POST(confirm());
    expect(res.status).toBe(409);
  });
});

describe("POST /api/account/deletion/cancel", () => {
  it("401 when signed out", async () => {
    expect((await cancelPOST()).status).toBe(401);
  });

  it("200 CANCELLED", async () => {
    signedIn();
    m.cancelDeletion.mockResolvedValue({ status: "CANCELLED" });
    const res = await cancelPOST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "CANCELLED" });
    expect(m.cancelDeletion).toHaveBeenCalledWith({ userId: "u1" });
  });

  it("emails the user that the request was cancelled", async () => {
    signedIn();
    angler();
    m.cancelDeletion.mockResolvedValue({ status: "CANCELLED" });
    await cancelPOST();
    expect(m.sendDeletionCancelledEmail).toHaveBeenCalledWith({
      to: "a@x.com",
      userName: "Aida",
      userId: "u1",
    });
  });

  it("a failed cancellation email does not change the 200", async () => {
    signedIn();
    angler();
    m.cancelDeletion.mockResolvedValue({ status: "CANCELLED" });
    m.sendDeletionCancelledEmail.mockRejectedValue(new Error("smtp down"));
    const res = await cancelPOST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "CANCELLED" });
  });

  it("sends no email when the cancel is refused", async () => {
    signedIn();
    m.cancelDeletion.mockRejectedValue(new DeletionError("NOT_CANCELLABLE"));
    await cancelPOST();
    expect(m.sendDeletionCancelledEmail).not.toHaveBeenCalled();
  });

  it("409 NOT_CANCELLABLE once the purge has started", async () => {
    signedIn();
    m.cancelDeletion.mockRejectedValue(new DeletionError("NOT_CANCELLABLE"));
    const res = await cancelPOST();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("NOT_CANCELLABLE");
  });

  it("404 NO_OPEN_REQUEST when there is nothing to cancel", async () => {
    signedIn();
    m.cancelDeletion.mockRejectedValue(new DeletionError("NO_OPEN_REQUEST"));
    expect((await cancelPOST()).status).toBe(404);
  });
});
