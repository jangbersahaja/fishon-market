import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
  reqUpdate: vi.fn(),
  txReqUpdate: vi.fn(),
  userFindUnique: vi.fn(),
  userUpdate: vi.fn(),
  counts: vi.fn(),
  transaction: vi.fn(),
  anonymize: vi.fn(),
  runBlobCleanup: vi.fn(),
  revoke: vi.fn(),
  sendCompleted: vi.fn(),
  sendPostponed: vi.fn(),
  outstanding: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/database/prisma", () => ({
  prisma: {
    accountDeletionRequest: {
      findMany: m.findMany,
      updateMany: m.updateMany,
      update: m.reqUpdate,
    },
    user: { findUnique: m.userFindUnique, update: m.userUpdate },
    favorite: { count: m.counts },
    notification: { count: m.counts },
    booking: { count: m.counts },
    review: { count: m.counts },
    conversation: { count: m.counts },
    $transaction: m.transaction,
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: m.logInfo, warn: m.logWarn, error: m.logError },
}));
vi.mock("../anonymize", () => ({ anonymizeMarketUser: m.anonymize }));
vi.mock("../cleanup", () => ({
  avatarPrefix: (id: string) => `user-avatars/${id}/`,
  revokeGoogleTokensFor: m.revoke,
  runBlobCleanup: m.runBlobCleanup,
}));
vi.mock("../emails", () => ({
  sendDeletionCompletedEmail: m.sendCompleted,
  sendDeletionPostponedEmail: m.sendPostponed,
}));
vi.mock("../outstanding", () => ({ getOutstandingItems: m.outstanding }));

import { DELETION_POLICY, type DeletionPolicy } from "../policy";
import { LEASE_MS, MAX_ATTEMPTS, processAccountDeletions } from "../worker";

const NOW = new Date("2027-02-01T00:00:00.000Z");
const ready: DeletionPolicy = {
  ...DELETION_POLICY,
  version: "t-1",
  postCompletionHoldDays: 14,
  categories: { ...DELETION_POLICY.categories, messageContent: "REDACT" },
};
const OPEN = {
  ACCOUNT_DELETION_PURGE_ENABLED: "true",
  ACCOUNT_DELETION_APPROVED_POLICY_VERSION: "t-1",
};

const candidate = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  userId: "u1",
  attemptCount: 0,
  postponedNoticeSentAt: null,
  ...over,
});
const user = (over: Record<string, unknown> = {}) => ({
  id: "u1",
  email: "aida@example.com",
  name: "Aida",
  phone: "012",
  image: null,
  accountStatus: "PENDING_DELETION",
  ...over,
});

const run = (env: Record<string, string> = OPEN, policy = ready) =>
  processAccountDeletions({ now: NOW, policy, env });

beforeEach(() => {
  vi.clearAllMocks();
  // first findMany = candidates, any later call = pending-cleanup retry (none)
  m.findMany.mockResolvedValueOnce([candidate()]).mockResolvedValue([]);
  m.updateMany.mockResolvedValue({ count: 1 }); // lease acquired
  m.reqUpdate.mockResolvedValue({});
  m.txReqUpdate.mockResolvedValue({});
  m.outstanding.mockResolvedValue({ codes: [], counts: {} });
  m.userFindUnique.mockResolvedValue(user());
  m.counts.mockResolvedValue(3);
  m.revoke.mockResolvedValue(0);
  m.runBlobCleanup.mockResolvedValue(null);
  m.sendCompleted.mockResolvedValue(undefined);
  m.sendPostponed.mockResolvedValue(undefined);
  m.anonymize.mockResolvedValue({
    outcome: "ANONYMIZED",
    blobUrls: ["https://x.public.blob.vercel-storage.com/a.jpg"],
    counts: { favorites: 1 },
  });
  m.transaction.mockImplementation(async (cb: any) =>
    cb({ accountDeletionRequest: { update: m.txReqUpdate } })
  );
});

describe("candidate selection and the lease", () => {
  it("selects due PENDING requests and every AWAITING_RESOLUTION one", async () => {
    await run();
    expect(m.findMany.mock.calls[0][0].where).toEqual({
      OR: [
        { status: "PENDING", scheduledFor: { lte: NOW } },
        { status: "AWAITING_RESOLUTION" },
      ],
    });
  });

  it("takes the lease with a conditional update (no overlap between runs)", async () => {
    await run();
    expect(m.updateMany).toHaveBeenCalledWith({
      where: {
        id: "r1",
        status: { in: ["PENDING", "AWAITING_RESOLUTION"] },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: NOW } }],
      },
      data: {
        status: "PROCESSING",
        leaseUntil: new Date(NOW.getTime() + LEASE_MS),
      },
    });
  });

  it("skips a request another run already leased, touching nothing else", async () => {
    m.updateMany.mockResolvedValue({ count: 0 });
    const s = await run();
    expect(s.skipped).toBe(1);
    expect(m.outstanding).not.toHaveBeenCalled();
    expect(m.anonymize).not.toHaveBeenCalled();
  });
});

describe("open items: wait", () => {
  beforeEach(() =>
    m.outstanding.mockResolvedValue({
      codes: ["ACTIVE_BOOKINGS"],
      counts: { ACTIVE_BOOKINGS: 2 },
    })
  );

  it("checks in purge mode with the policy", async () => {
    await run();
    expect(m.outstanding).toHaveBeenCalledWith("u1", NOW, {
      mode: "purge",
      policy: ready,
    });
  });

  it("puts the request back to AWAITING_RESOLUTION with codes and counts only", async () => {
    const s = await run();
    expect(s.postponed).toBe(1);
    expect(m.reqUpdate).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: expect.objectContaining({
        status: "AWAITING_RESOLUTION",
        blockers: { codes: ["ACTIVE_BOOKINGS"], counts: { ACTIVE_BOOKINGS: 2 } },
        leaseUntil: null,
      }),
    });
    expect(m.anonymize).not.toHaveBeenCalled();
    expect(m.userUpdate).not.toHaveBeenCalled();
  });

  it("emails the user once, and records that it did", async () => {
    await run();
    expect(m.sendPostponed).toHaveBeenCalledWith({
      to: "aida@example.com",
      userName: "Aida",
      codes: ["ACTIVE_BOOKINGS"],
      userId: "u1",
    });
    expect(m.reqUpdate).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: { postponedNoticeSentAt: NOW },
    });
  });

  it("does not email again on later runs", async () => {
    m.findMany.mockReset();
    m.findMany
      .mockResolvedValueOnce([candidate({ postponedNoticeSentAt: new Date() })])
      .mockResolvedValue([]);
    await run();
    expect(m.sendPostponed).not.toHaveBeenCalled();
  });

  it("an email failure does not fail the run, and is retried next time", async () => {
    m.sendPostponed.mockRejectedValue(new Error("smtp down"));
    const s = await run();
    expect(s.postponed).toBe(1);
    expect(s.failed).toBe(0);
    expect(m.reqUpdate).not.toHaveBeenCalledWith({
      where: { id: "r1" },
      data: { postponedNoticeSentAt: NOW },
    });
  });
});

describe("policy gates: dry run", () => {
  it("changes no account when the policy is incomplete, even with the switch on", async () => {
    const s = await run(OPEN, DELETION_POLICY);
    expect(s.dryRun).toBe(true);
    expect(s.blockedByPolicy).toBe(1);
    expect(m.anonymize).not.toHaveBeenCalled();
    expect(m.transaction).not.toHaveBeenCalled();
    expect(m.userUpdate).not.toHaveBeenCalled();
    expect(m.sendCompleted).not.toHaveBeenCalled();
  });

  it("changes no account when purge is disabled", async () => {
    const s = await run({ ACCOUNT_DELETION_APPROVED_POLICY_VERSION: "t-1" });
    expect(s.dryRun).toBe(true);
    expect(m.anonymize).not.toHaveBeenCalled();
  });

  it("changes no account when the approved version does not match", async () => {
    const s = await run({
      ACCOUNT_DELETION_PURGE_ENABLED: "true",
      ACCOUNT_DELETION_APPROVED_POLICY_VERSION: "other",
    });
    expect(s.dryRun).toBe(true);
    expect(m.anonymize).not.toHaveBeenCalled();
  });

  it("logs counts of what it would touch, and parks the request with POLICY_NOT_APPROVED", async () => {
    await run({}, DELETION_POLICY);
    expect(m.logInfo).toHaveBeenCalledWith(
      "account_deletion_dry_run",
      expect.objectContaining({
        requestId: "r1",
        counts: { favorites: 3, notifications: 3, bookings: 3, reviews: 3, conversations: 3 },
      })
    );
    const data = m.reqUpdate.mock.calls.find(
      (c) => c[0].data.blockers?.codes?.[0] === "POLICY_NOT_APPROVED"
    )![0].data;
    expect(data.status).toBe("AWAITING_RESOLUTION");
    expect(data.blockers.reasons).toEqual(
      expect.arrayContaining(["POLICY_INCOMPLETE", "PURGE_DISABLED"])
    );
  });

  it("open items are reported before the policy gate", async () => {
    m.outstanding.mockResolvedValue({ codes: ["PAYMENT_SESSION_OPEN"], counts: { PAYMENT_SESSION_OPEN: 1 } });
    const s = await run({}, DELETION_POLICY);
    expect(s.postponed).toBe(1);
    expect(s.blockedByPolicy).toBe(0);
  });
});

describe("purge (all gates open)", () => {
  it("anonymizes inside one transaction and completes the request", async () => {
    const s = await run();
    expect(s.completed).toBe(1);
    expect(s.dryRun).toBe(false);
    expect(m.transaction).toHaveBeenCalledTimes(1);
    expect(m.transaction.mock.calls[0][1]).toEqual({ timeout: 30000, maxWait: 10000 });
    expect(m.anonymize).toHaveBeenCalledWith(
      expect.anything(),
      { userId: "u1", email: "aida@example.com", phone: "012", image: null },
      ready,
      NOW
    );
    expect(m.txReqUpdate).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: expect.objectContaining({
        status: "COMPLETED",
        outcome: "ANONYMIZED",
        completedAt: NOW,
        policyVersion: "t-1",
        reason: null,
        blockers: Prisma.DbNull,
        leaseUntil: null,
      }),
    });
  });

  it("revokes Google tokens before the transaction", async () => {
    const order: string[] = [];
    m.revoke.mockImplementation(async () => void order.push("revoke"));
    m.transaction.mockImplementation(async (cb: any) => {
      order.push("tx");
      return cb({ accountDeletionRequest: { update: m.txReqUpdate } });
    });
    await run();
    expect(order).toEqual(["revoke", "tx"]);
  });

  it("deletes the avatar prefix and the collected blobs after the commit", async () => {
    await run();
    expect(m.runBlobCleanup).toHaveBeenCalledWith({
      blobPrefixes: ["user-avatars/u1/"],
      blobUrls: ["https://x.public.blob.vercel-storage.com/a.jpg"],
    });
  });

  it("records leftover cleanup on the request so a later run retries it", async () => {
    m.runBlobCleanup.mockResolvedValueOnce({ blobUrls: ["x"] });
    await run();
    expect(m.reqUpdate).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: { pendingCleanup: { blobUrls: ["x"] } },
    });
  });

  it("sends the farewell email to the ORIGINAL address, with no user id", async () => {
    await run();
    expect(m.sendCompleted).toHaveBeenCalledWith({
      to: "aida@example.com",
      userName: "Aida",
    });
  });

  it("a farewell-email failure does not undo the purge", async () => {
    m.sendCompleted.mockRejectedValue(new Error("smtp down"));
    const s = await run();
    expect(s.completed).toBe(1);
    expect(s.failed).toBe(0);
    expect(m.logWarn).toHaveBeenCalled();
  });

  it("completes a request whose account is already DELETED, without anonymizing again", async () => {
    m.userFindUnique.mockResolvedValue(user({ accountStatus: "DELETED" }));
    const s = await run();
    expect(s.completed).toBe(1);
    expect(m.anonymize).not.toHaveBeenCalled();
    expect(m.reqUpdate).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: expect.objectContaining({ status: "COMPLETED", outcome: "ANONYMIZED" }),
    });
  });

  it("completes a request whose user row is already gone as HARD_DELETED", async () => {
    m.userFindUnique.mockResolvedValue(null);
    await run();
    expect(m.reqUpdate).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: expect.objectContaining({ outcome: "HARD_DELETED" }),
    });
  });
});

describe("failures", () => {
  it("returns the request to AWAITING_RESOLUTION and counts the attempt", async () => {
    m.anonymize.mockRejectedValue(Object.assign(new Error("boom a@x.com"), { code: "P2034" }));
    const s = await run();
    expect(s.failed).toBe(1);
    expect(s.completed).toBe(0);
    expect(m.reqUpdate).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: expect.objectContaining({
        status: "AWAITING_RESOLUTION",
        attemptCount: 1,
        lastErrorCode: "P2034",
        leaseUntil: null,
      }),
    });
    expect(m.logError).not.toHaveBeenCalled();
  });

  it("stores only an error code, never the message", async () => {
    m.anonymize.mockRejectedValue(new Error("secret a@x.com"));
    await run();
    const data = m.reqUpdate.mock.calls.at(-1)![0].data;
    expect(JSON.stringify(data)).not.toContain("secret");
    expect(JSON.stringify(data)).not.toContain("a@x.com");
    expect(data.lastErrorCode).toBe("Error");
  });

  it(`gives up after ${MAX_ATTEMPTS} attempts: FAILED and one alert event`, async () => {
    m.findMany.mockReset();
    m.findMany
      .mockResolvedValueOnce([candidate({ attemptCount: MAX_ATTEMPTS - 1 })])
      .mockResolvedValue([]);
    m.anonymize.mockRejectedValue(new Error("boom"));
    await run();
    expect(m.reqUpdate).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: expect.objectContaining({ status: "FAILED", attemptCount: MAX_ATTEMPTS }),
    });
    expect(m.logError).toHaveBeenCalledWith("account_deletion_failed", {
      requestId: "r1",
      code: "Error",
    });
  });

  it("one failing request does not stop the next", async () => {
    m.findMany.mockReset();
    m.findMany
      .mockResolvedValueOnce([candidate(), candidate({ id: "r2", userId: "u2" })])
      .mockResolvedValue([]);
    m.userFindUnique.mockResolvedValueOnce(user()).mockResolvedValueOnce(user({ id: "u2" }));
    m.anonymize.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({
      outcome: "ANONYMIZED",
      blobUrls: [],
      counts: {},
    });
    const s = await run();
    expect(s.failed).toBe(1);
    expect(s.completed).toBe(1);
  });
});

describe("retrying leftover blob cleanup", () => {
  it("retries COMPLETED requests that still have pending cleanup, and clears it when done", async () => {
    m.findMany.mockReset();
    m.findMany
      .mockResolvedValueOnce([]) // no candidates
      .mockResolvedValueOnce([{ id: "r9", pendingCleanup: { blobUrls: ["x"] } }]);
    const s = await run();
    expect(m.findMany.mock.calls[1][0].where).toEqual({
      status: "COMPLETED",
      pendingCleanup: { not: Prisma.DbNull },
    });
    expect(m.runBlobCleanup).toHaveBeenCalledWith({ blobUrls: ["x"] });
    expect(m.reqUpdate).toHaveBeenCalledWith({
      where: { id: "r9" },
      data: { pendingCleanup: Prisma.DbNull },
    });
    expect(s.cleanupRetried).toBe(1);
  });

  it("keeps the leftover when the retry still cannot finish", async () => {
    m.findMany.mockReset();
    m.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "r9", pendingCleanup: { blobUrls: ["x"] } }]);
    m.runBlobCleanup.mockResolvedValue({ blobUrls: ["x"] });
    await run();
    expect(m.reqUpdate).toHaveBeenCalledWith({
      where: { id: "r9" },
      data: { pendingCleanup: { blobUrls: ["x"] } },
    });
  });
});

describe("summary", () => {
  it("contains counts and flags only, no personal data", async () => {
    const s = await run();
    expect(Object.keys(s).sort()).toEqual(
      [
        "blockedByPolicy",
        "cleanupRetried",
        "completed",
        "considered",
        "dryRun",
        "failed",
        "postponed",
        "skipped",
      ].sort()
    );
    expect(JSON.stringify(s)).not.toContain("aida");
  });
});
