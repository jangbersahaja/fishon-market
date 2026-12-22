import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  users: [] as any[],
  requests: [] as any[],
  seq: 0,
  failNextCreateWith: null as any,
  onCreateFail: null as null | (() => void),
  outstandingCalls: [] as any[],
}));

function matches(row: any, where: any): boolean {
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (v && typeof v === "object" && Array.isArray(v.in)) return v.in.includes(row[k]);
    return row[k] === v;
  });
}
const byRequestedDesc = (a: any, b: any) =>
  b.requestedAt.getTime() - a.requestedAt.getTime();

vi.mock("@/lib/database/prisma", () => {
  const tx = {
    user: {
      findUnique: async ({ where }: any) =>
        db.users.find((u) => u.id === where.id) ?? null,
      update: async ({ where, data }: any) => {
        const u = db.users.find((x) => x.id === where.id)!;
        Object.assign(u, data);
        return u;
      },
      updateMany: async ({ where, data }: any) => {
        const hits = db.users.filter((u) => matches(u, where));
        hits.forEach((u) => Object.assign(u, data));
        return { count: hits.length };
      },
    },
    accountDeletionRequest: {
      findUnique: async ({ where }: any) =>
        db.requests.find((r) => r.idempotencyKey === where.idempotencyKey) ?? null,
      findFirst: async ({ where }: any) =>
        db.requests.filter((r) => matches(r, where)).sort(byRequestedDesc)[0] ?? null,
      create: async ({ data }: any) => {
        if (db.failNextCreateWith) {
          const err = db.failNextCreateWith;
          db.failNextCreateWith = null;
          // A concurrent request commits just before our insert collides.
          db.onCreateFail?.();
          db.onCreateFail = null;
          throw err;
        }
        const row = {
          id: `req${++db.seq}`,
          blockers: null,
          cancelledAt: null,
          ...data,
        };
        db.requests.push(row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        const hits = db.requests.filter((r) => matches(r, where));
        hits.forEach((r) => Object.assign(r, data));
        return { count: hits.length };
      },
    },
  };
  return {
    prisma: { ...tx, $transaction: async (cb: any) => cb(tx) },
  };
});

vi.mock("../outstanding", () => ({
  getOutstandingItems: async (...args: any[]) => {
    db.outstandingCalls.push(args);
    return { codes: ["ACTIVE_BOOKINGS"], counts: { ACTIVE_BOOKINGS: 1 } };
  },
}));

import { DeletionError } from "../errors";
import {
  cancelDeletion,
  getDeletionOverview,
  requestDeletion,
  retainedItems,
} from "../service";
import { DELETION_POLICY } from "../policy";

const NOW = new Date("2026-12-08T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

const user = (over: Record<string, unknown> = {}) => ({
  id: "u1",
  role: "ANGLER",
  accountStatus: "ACTIVE",
  deletionRequestedAt: null,
  deletionScheduledFor: null,
  sessionVersion: 0,
  ...over,
});

const req = (over: Record<string, unknown> = {}) => ({
  id: "r-existing",
  userId: "u1",
  userRole: "ANGLER",
  status: "PENDING",
  source: "WEB",
  idempotencyKey: "key-existing",
  requestedAt: new Date(NOW.getTime() - DAY),
  scheduledFor: new Date(NOW.getTime() + 29 * DAY),
  blockers: null,
  cancelledAt: null,
  ...over,
});

const input = (over: Record<string, unknown> = {}) => ({
  userId: "u1",
  idempotencyKey: "key-1",
  source: "WEB" as const,
  now: NOW,
  ...over,
});

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toBeInstanceOf(DeletionError);
  await expect(p).rejects.toMatchObject({ code });
}

beforeEach(() => {
  db.users.length = 0;
  db.requests.length = 0;
  db.seq = 0;
  db.failNextCreateWith = null;
  db.onCreateFail = null;
  db.outstandingCalls.length = 0;
  db.users.push(user());
});

describe("requestDeletion", () => {
  it("creates a PENDING request 30 days out and marks the user PENDING_DELETION", async () => {
    const { request, replayed } = await requestDeletion(input());
    expect(replayed).toBe(false);
    expect(request.status).toBe("PENDING");
    expect(request.scheduledFor.getTime()).toBe(NOW.getTime() + 30 * DAY);

    const u = db.users[0];
    expect(u.accountStatus).toBe("PENDING_DELETION");
    expect(u.deletionRequestedAt).toEqual(NOW);
    expect(u.deletionScheduledFor).toEqual(request.scheduledFor);
  });

  it("does not bump sessionVersion, so the user can still sign in to cancel", async () => {
    await requestDeletion(input());
    expect(db.users[0].sessionVersion).toBe(0);
  });

  it("snapshots the role and source on the request", async () => {
    await requestDeletion(input({ source: "MOBILE" }));
    expect(db.requests[0]).toMatchObject({ userRole: "ANGLER", source: "MOBILE" });
  });

  it("accepts GUEST accounts", async () => {
    db.users[0] = user({ role: "GUEST" });
    const { request } = await requestDeletion(input());
    expect(request.status).toBe("PENDING");
  });

  it("refuses ADMIN accounts and writes nothing", async () => {
    db.users[0] = user({ role: "ADMIN" });
    await expectCode(requestDeletion(input()), "ROLE_NOT_ELIGIBLE");
    expect(db.requests).toHaveLength(0);
    expect(db.users[0].accountStatus).toBe("ACTIVE");
  });

  it("returns USER_NOT_FOUND for an unknown user", async () => {
    await expectCode(requestDeletion(input({ userId: "nope" })), "USER_NOT_FOUND");
  });

  it("is idempotent: the same key returns the original request", async () => {
    const first = await requestDeletion(input());
    const again = await requestDeletion(input());
    expect(again.replayed).toBe(true);
    expect(again.request.id).toBe(first.request.id);
    expect(db.requests).toHaveLength(1);
  });

  it("rejects an idempotency key that belongs to another user", async () => {
    db.requests.push(req({ userId: "someone-else", idempotencyKey: "key-1" }));
    await expectCode(requestDeletion(input()), "IDEMPOTENCY_KEY_CONFLICT");
  });

  it("allows only one open request: a new key gets DELETION_ALREADY_REQUESTED with the existing one", async () => {
    await requestDeletion(input());
    const p = requestDeletion(input({ idempotencyKey: "key-2" }));
    await expectCode(p, "DELETION_ALREADY_REQUESTED");
    await expect(p).rejects.toMatchObject({
      details: { request: { id: "req1" } },
    });
    expect(db.requests).toHaveLength(1);
  });

  it("treats AWAITING_RESOLUTION and PROCESSING as open too", async () => {
    for (const status of ["AWAITING_RESOLUTION", "PROCESSING"]) {
      db.requests.length = 0;
      db.requests.push(req({ status }));
      await expectCode(
        requestDeletion(input({ idempotencyKey: `k-${status}` })),
        "DELETION_ALREADY_REQUESTED"
      );
    }
  });

  it("allows a new request after an earlier one was cancelled", async () => {
    db.requests.push(req({ status: "CANCELLED" }));
    const { request } = await requestDeletion(input());
    expect(request.status).toBe("PENDING");
  });

  it("refuses an account that is not ACTIVE", async () => {
    db.users[0] = user({ accountStatus: "DELETED" });
    await expectCode(requestDeletion(input()), "ACCOUNT_NOT_ACTIVE");
  });

  it("trims and caps the optional reason at 500 characters", async () => {
    await requestDeletion(input({ reason: `  ${"x".repeat(600)}  ` }));
    expect(db.requests[0].reason).toHaveLength(500);
    db.requests.length = 0;
    db.users[0] = user();
    await requestDeletion(input({ idempotencyKey: "k2", reason: "   " }));
    expect(db.requests[0].reason).toBeNull();
  });

  it("on a unique-index race (different key), returns the winner as DELETION_ALREADY_REQUESTED", async () => {
    db.failNextCreateWith = Object.assign(new Error("unique"), { code: "P2002" });
    db.onCreateFail = () =>
      db.requests.push(req({ id: "winner", idempotencyKey: "other-key" }));
    const p = requestDeletion(input({ idempotencyKey: "key-race" }));
    await expectCode(p, "DELETION_ALREADY_REQUESTED");
    await expect(p).rejects.toMatchObject({
      details: { request: { id: "winner" } },
    });
  });

  it("on a unique-index race with the same key, replays instead of failing", async () => {
    db.failNextCreateWith = Object.assign(new Error("unique"), { code: "P2002" });
    db.onCreateFail = () =>
      db.requests.push(req({ id: "winner", idempotencyKey: "key-1" }));
    const r = await requestDeletion(input({ idempotencyKey: "key-1" }));
    expect(r.replayed).toBe(true);
    expect(r.request.id).toBe("winner");
  });

  it("rethrows unexpected errors", async () => {
    db.failNextCreateWith = new Error("db down");
    await expect(requestDeletion(input())).rejects.toThrow("db down");
  });
});

describe("cancelDeletion", () => {
  beforeEach(() => {
    db.users[0] = user({
      accountStatus: "PENDING_DELETION",
      deletionRequestedAt: NOW,
      deletionScheduledFor: new Date(NOW.getTime() + 30 * DAY),
    });
  });

  it("cancels a PENDING request and restores the account", async () => {
    db.requests.push(req({ status: "PENDING" }));
    const out = await cancelDeletion({ userId: "u1", now: NOW });
    expect(out).toEqual({ status: "CANCELLED" });
    expect(db.requests[0].status).toBe("CANCELLED");
    expect(db.requests[0].cancelledAt).toEqual(NOW);
    expect(db.users[0]).toMatchObject({
      accountStatus: "ACTIVE",
      deletionRequestedAt: null,
      deletionScheduledFor: null,
    });
  });

  it("cancels an AWAITING_RESOLUTION request", async () => {
    db.requests.push(req({ status: "AWAITING_RESOLUTION" }));
    await cancelDeletion({ userId: "u1", now: NOW });
    expect(db.requests[0].status).toBe("CANCELLED");
    expect(db.users[0].accountStatus).toBe("ACTIVE");
  });

  it("refuses once the worker holds the lease (PROCESSING) and leaves the account alone", async () => {
    db.requests.push(req({ status: "PROCESSING" }));
    await expectCode(cancelDeletion({ userId: "u1", now: NOW }), "NOT_CANCELLABLE");
    expect(db.requests[0].status).toBe("PROCESSING");
    expect(db.users[0].accountStatus).toBe("PENDING_DELETION");
  });

  it.each(["COMPLETED", "FAILED"])("refuses a %s request", async (status) => {
    db.requests.push(req({ status }));
    await expectCode(cancelDeletion({ userId: "u1", now: NOW }), "NOT_CANCELLABLE");
  });

  it("returns NO_OPEN_REQUEST when the user never asked", async () => {
    await expectCode(cancelDeletion({ userId: "u1", now: NOW }), "NO_OPEN_REQUEST");
  });

  it("returns NO_OPEN_REQUEST when the latest request is already cancelled", async () => {
    db.requests.push(req({ status: "CANCELLED" }));
    await expectCode(cancelDeletion({ userId: "u1", now: NOW }), "NO_OPEN_REQUEST");
  });

  it("never restores a DELETED account", async () => {
    db.users[0] = user({ accountStatus: "DELETED" });
    db.requests.push(req({ status: "PENDING" }));
    await cancelDeletion({ userId: "u1", now: NOW });
    expect(db.users[0].accountStatus).toBe("DELETED");
  });

  it("only touches the caller's own requests", async () => {
    db.requests.push(req({ status: "PENDING", userId: "other", id: "o1" }));
    await expectCode(cancelDeletion({ userId: "u1", now: NOW }), "NO_OPEN_REQUEST");
    expect(db.requests[0].status).toBe("PENDING");
  });
});

describe("retainedItems", () => {
  it("always lists the financial records", () => {
    const items = retainedItems(DELETION_POLICY).map((i) => i.item);
    expect(items).toEqual(
      expect.arrayContaining(["bookings_and_payments", "refund_records"])
    );
  });

  it("lists chat only when it is kept for a delay (DELETE_LATER)", () => {
    expect(retainedItems(DELETION_POLICY)).toContainEqual({
      item: "chat_messages",
      reason: "dispute_window",
    });
    const redact = {
      ...DELETION_POLICY,
      categories: { ...DELETION_POLICY.categories, messageContent: "REDACT" as const },
    };
    expect(retainedItems(redact).map((i) => i.item)).not.toContain("chat_messages");
  });
});

describe("getDeletionOverview", () => {
  it("lets an active angler request, with a preview of open items", async () => {
    const o = await getDeletionOverview("u1", NOW);
    expect(o).toMatchObject({
      accountStatus: "ACTIVE",
      canRequest: true,
      request: null,
      gracePeriodDays: 30,
      messageRetentionDays: 30,
      outstanding: { codes: ["ACTIVE_BOOKINGS"] },
    });
    expect(o.deletes.length).toBeGreaterThan(0);
    expect(o.retains.length).toBeGreaterThan(0);
    expect(db.outstandingCalls[0][2]).toEqual({ mode: "preview" });
  });

  it("cannot request while a request is open, and returns it", async () => {
    db.users[0] = user({ accountStatus: "PENDING_DELETION" });
    db.requests.push(req({ status: "PENDING" }));
    const o = await getDeletionOverview("u1", NOW);
    expect(o.canRequest).toBe(false);
    expect(o.request).toMatchObject({ id: "r-existing", status: "PENDING" });
  });

  it("cannot request for an ADMIN", async () => {
    db.users[0] = user({ role: "ADMIN" });
    expect((await getDeletionOverview("u1", NOW)).canRequest).toBe(false);
  });

  it("returns USER_NOT_FOUND for an unknown user", async () => {
    await expectCode(getDeletionOverview("nope", NOW), "USER_NOT_FOUND");
  });
});
