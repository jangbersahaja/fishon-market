import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DELETED_USER_NAME,
  TOMBSTONE_DOMAIN,
  anonymizeMarketUser,
  isTombstoneEmail,
  tombstoneEmail,
  type PurgeSnapshot,
} from "../anonymize";
import { DELETION_POLICY, type DeletionPolicy } from "../policy";

const NOW = new Date("2027-01-10T00:00:00.000Z");
const SNAP: PurgeSnapshot = {
  userId: "u1",
  email: "Aida@Example.com",
  phone: "+60123456789",
  image: "https://x.public.blob.vercel-storage.com/user-avatars/u1/a.jpg",
};

const full: DeletionPolicy = {
  ...DELETION_POLICY,
  version: "t",
  postCompletionHoldDays: 14,
  categories: { ...DELETION_POLICY.categories, messageContent: "REDACT" },
};

const model = () => ({
  findMany: vi.fn().mockResolvedValue([]),
  update: vi.fn().mockResolvedValue({}),
  updateMany: vi.fn().mockResolvedValue({ count: 0 }),
  deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
  delete: vi.fn().mockResolvedValue({}),
  count: vi.fn().mockResolvedValue(0),
});

function makeTx() {
  return {
    booking: model(),
    review: model(),
    conversation: model(),
    message: model(),
    emailLog: model(),
    sMSLog: model(),
    analyticsEvent: model(),
    userCampaignInteraction: model(),
    newsletterSubscription: model(),
    favorite: model(),
    notification: model(),
    notificationPreferences: model(),
    userPromoCodeAssignment: model(),
    account: model(),
    session: model(),
    paymentSession: model(),
    verificationCode: model(),
    verificationToken: model(),
    blogPost: model(),
    blogComment: model(),
    user: model(),
  };
}
type Tx = ReturnType<typeof makeTx>;
const run = (tx: Tx, policy = full, snap = SNAP) =>
  anonymizeMarketUser(tx as any, snap, policy, NOW);

const FINANCIAL = [
  "tripPrice",
  "finalPrice",
  "platformFee",
  "serviceFee",
  "captainEarnings",
  "status",
  "paymentTransactionId",
  "paymentMethod",
  "paymentIntentId",
  "refundAmount",
  "refundStatus",
  "refundedAt",
  "payoutStatus",
  "payoutBatchId",
  "cancellationPolicy",
  "discount",
  "date",
  "userId",
];

let tx: Tx;
beforeEach(() => {
  tx = makeTx();
  tx.booking.count.mockResolvedValue(2); // bookings exist: keep the user row
});

describe("tombstone helpers", () => {
  it("builds a non-deliverable, per-user address", () => {
    expect(tombstoneEmail("u1")).toBe(`deleted-u1@${TOMBSTONE_DOMAIN}`);
    expect(TOMBSTONE_DOMAIN).toBe("deleted.invalid");
  });
  it("recognises it", () => {
    expect(isTombstoneEmail("deleted-u1@deleted.invalid")).toBe(true);
    expect(isTombstoneEmail("A@Deleted.Invalid")).toBe(true);
    expect(isTombstoneEmail("a@example.com")).toBe(false);
  });
});

describe("bookings: kept, never financially altered", () => {
  it("replaces participant names and phones but keeps counts and isBooker", async () => {
    tx.booking.findMany.mockResolvedValue([
      {
        id: "b1",
        guests: {
          adults: 2,
          children: 1,
          participants: [
            { name: "Aida", phone: "012", isBooker: true },
            { name: "Zul", phone: "013", isBooker: false },
          ],
        },
      },
    ]);
    await run(tx);
    expect(tx.booking.update).toHaveBeenCalledWith({
      where: { id: "b1" },
      data: {
        guests: {
          adults: 2,
          children: 1,
          participants: [
            { name: DELETED_USER_NAME, phone: null, isBooker: true },
            { name: DELETED_USER_NAME, phone: null, isBooker: false },
          ],
        },
      },
    });
  });

  it("skips bookings with no participants", async () => {
    tx.booking.findMany.mockResolvedValue([
      { id: "b1", guests: { adults: 1, children: 0 } },
      { id: "b2", guests: null },
    ]);
    await run(tx);
    expect(tx.booking.update).not.toHaveBeenCalled();
  });

  it("clears the angler's note, and the reason only when the ANGLER cancelled", async () => {
    await run(tx);
    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", note: { not: null } },
      data: { note: null },
    });
    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", cancelledBy: "ANGLER", cancellationReason: { not: null } },
      data: { cancellationReason: null },
    });
  });

  it("never writes a financial field and never deletes a booking", async () => {
    tx.booking.findMany.mockResolvedValue([
      { id: "b1", guests: { participants: [{ name: "A", phone: "1" }] } },
    ]);
    await run(tx);
    const written = [
      ...tx.booking.update.mock.calls.map((c: any[]) => c[0].data),
      ...tx.booking.updateMany.mock.calls.map((c: any[]) => c[0].data),
    ].flatMap((d) => Object.keys(d));
    expect(written.length).toBeGreaterThan(0);
    for (const key of written) expect(FINANCIAL).not.toContain(key);
    expect(tx.booking.delete).not.toHaveBeenCalled();
    expect(tx.booking.deleteMany).not.toHaveBeenCalled();
  });

  it("leaves participants and free text alone when the policy is null (retain)", async () => {
    const p: DeletionPolicy = {
      ...full,
      categories: {
        ...full.categories,
        bookingParticipants: null,
        bookingFreeText: null,
      },
    };
    await run(tx, p);
    expect(tx.booking.findMany).not.toHaveBeenCalled();
    expect(tx.booking.updateMany).not.toHaveBeenCalled();
  });
});

describe("reviews", () => {
  it("KEEP_ANONYMOUS leaves reviews alone", async () => {
    await run(tx);
    expect(tx.review.deleteMany).not.toHaveBeenCalled();
  });

  it("REMOVE deletes them and queues only the blob media for deletion", async () => {
    tx.review.findMany.mockResolvedValue([
      {
        photos: ["https://x.public.blob.vercel-storage.com/r/p1.jpg", "https://other.com/p.jpg"],
        videos: ["https://x.public.blob.vercel-storage.com/r/v1.mp4"],
      },
    ]);
    tx.review.deleteMany.mockResolvedValue({ count: 1 });
    const p: DeletionPolicy = {
      ...full,
      categories: { ...full.categories, reviews: "REMOVE" },
    };
    const r = await run(tx, p);
    expect(tx.review.deleteMany).toHaveBeenCalledWith({ where: { userId: "u1" } });
    expect(r.blobUrls).toContain("https://x.public.blob.vercel-storage.com/r/p1.jpg");
    expect(r.blobUrls).toContain("https://x.public.blob.vercel-storage.com/r/v1.mp4");
    expect(r.blobUrls).not.toContain("https://other.com/p.jpg");
  });
});

describe("chat", () => {
  it("always replaces the angler's name snapshot on their messages", async () => {
    await run(tx);
    expect(tx.message.updateMany).toHaveBeenCalledWith({
      where: { senderType: "angler", senderId: "u1" },
      data: { senderName: DELETED_USER_NAME },
    });
  });

  it("REDACT removes snapshots, metadata and the angler's text, and the list preview", async () => {
    tx.conversation.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    await run(tx);
    expect(tx.message.updateMany).toHaveBeenCalledWith({
      where: { conversationId: { in: ["c1", "c2"] } },
      data: { bookingSnapshot: Prisma.DbNull, metadata: Prisma.DbNull },
    });
    expect(tx.message.updateMany).toHaveBeenCalledWith({
      where: { conversationId: { in: ["c1", "c2"] }, senderType: "angler", senderId: "u1" },
      data: { content: "[removed]" },
    });
    expect(tx.conversation.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["c1", "c2"] } },
      data: { lastMessagePreview: null },
    });
  });

  it("DELETE_LATER keeps the chat as it is for now, but still replaces the name", async () => {
    tx.conversation.findMany.mockResolvedValue([{ id: "c1" }]);
    const p: DeletionPolicy = {
      ...full,
      messageRetentionDaysAfterDeletion: 30,
      categories: { ...full.categories, messageContent: "DELETE_LATER" },
    };
    const r = await run(tx, p);
    const calls = tx.message.updateMany.mock.calls.map((c: any[]) => c[0].data);
    expect(calls).toEqual([{ senderName: DELETED_USER_NAME }]);
    expect(tx.conversation.updateMany).not.toHaveBeenCalled();
    expect(tx.conversation.deleteMany).not.toHaveBeenCalled();
    expect(tx.message.deleteMany).not.toHaveBeenCalled();
    // The conversation still references the user, so the row is kept.
    expect(r.outcome).toBe("ANONYMIZED");
  });

  it("RETAIN keeps the message content for dispute evidence", async () => {
    tx.conversation.findMany.mockResolvedValue([{ id: "c1" }]);
    const p: DeletionPolicy = {
      ...full,
      categories: { ...full.categories, messageContent: "RETAIN" },
    };
    await run(tx, p);
    const calls = tx.message.updateMany.mock.calls.map((c: any[]) => c[0].data);
    expect(calls).toEqual([{ senderName: DELETED_USER_NAME }]);
    expect(tx.conversation.updateMany).not.toHaveBeenCalled();
  });
});

describe("logs, analytics and newsletter", () => {
  it("redacts email logs by user id or by the original address", async () => {
    await run(tx);
    expect(tx.emailLog.updateMany).toHaveBeenCalledWith({
      where: {
        OR: [{ userId: "u1" }, { to: { equals: "Aida@Example.com", mode: "insensitive" } }],
      },
      data: {
        to: "deleted-u1@deleted.invalid",
        metadata: Prisma.DbNull,
        errorMessage: null,
      },
    });
  });

  it("redacts SMS logs by user id and by phone, and by user id only when there is no phone", async () => {
    await run(tx);
    expect(tx.sMSLog.updateMany.mock.calls[0][0].where).toEqual({
      OR: [{ userId: "u1" }, { phone: "+60123456789" }],
    });
    expect(tx.sMSLog.updateMany.mock.calls[0][0].data).toMatchObject({
      phone: "REDACTED",
      message: "[removed]",
    });

    const tx2 = makeTx();
    tx2.booking.count.mockResolvedValue(1);
    await run(tx2, full, { ...SNAP, phone: null });
    expect(tx2.sMSLog.updateMany.mock.calls[0][0].where).toEqual({
      OR: [{ userId: "u1" }],
    });
  });

  it("unlinks analytics and campaign interactions but keeps the events", async () => {
    await run(tx);
    expect(tx.analyticsEvent.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
      data: { userId: null },
    });
    expect(tx.userCampaignInteraction.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
      data: { userId: null },
    });
  });

  it("removes the newsletter subscription by email, case-insensitively", async () => {
    await run(tx);
    expect(tx.newsletterSubscription.deleteMany).toHaveBeenCalledWith({
      where: { email: { equals: "Aida@Example.com", mode: "insensitive" } },
    });
  });
});

describe("rows with no reason to survive", () => {
  it("deletes them by user id", async () => {
    await run(tx);
    for (const name of [
      "favorite",
      "notification",
      "notificationPreferences",
      "userPromoCodeAssignment",
      "account",
      "session",
      "paymentSession",
    ] as const) {
      expect(tx[name].deleteMany).toHaveBeenCalledWith({ where: { userId: "u1" } });
    }
  });

  it("deletes verification codes and tokens by the lower-cased email", async () => {
    await run(tx);
    expect(tx.verificationCode.deleteMany).toHaveBeenCalledWith({
      where: { email: "aida@example.com" },
    });
    expect(tx.verificationToken.deleteMany).toHaveBeenCalledWith({
      where: { identifier: "aida@example.com" },
    });
  });
});

describe("the user row", () => {
  it("is KEPT and anonymized in place while bookings exist", async () => {
    const r = await run(tx);
    expect(r.outcome).toBe("ANONYMIZED");
    expect(tx.user.delete).not.toHaveBeenCalled();
    const { where, data } = tx.user.update.mock.calls[0][0];
    expect(where).toEqual({ id: "u1" });
    expect(data).toMatchObject({
      email: "deleted-u1@deleted.invalid",
      name: DELETED_USER_NAME,
      firstName: null,
      lastName: null,
      phone: null,
      bio: null,
      image: null,
      streetAddress: null,
      city: null,
      state: null,
      postcode: null,
      country: null,
      emergencyName: null,
      emergencyPhone: null,
      emergencyRelation: null,
      passwordHash: null,
      emailVerified: null,
      accountStatus: "DELETED",
      deletedAt: NOW,
      sessionVersion: { increment: 1 },
    });
  });

  it("does not keep the original email, name or phone anywhere in what it writes", async () => {
    await run(tx);
    const everything = JSON.stringify(
      Object.values(tx).flatMap((m: any) =>
        [m.update, m.updateMany].flatMap((f) => f.mock.calls.map((c: any[]) => c[0].data))
      )
    );
    expect(everything).not.toContain("Aida@Example.com");
    expect(everything).not.toContain("+60123456789");
  });

  it("is HARD-DELETED only when nothing depends on it", async () => {
    tx.booking.count.mockResolvedValue(0);
    const r = await run(tx);
    expect(r.outcome).toBe("HARD_DELETED");
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: "u1" } });
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it.each([
    ["booking", (t: Tx) => t.booking.count],
    ["review", (t: Tx) => t.review.count],
    ["blog post", (t: Tx) => t.blogPost.count],
    ["blog comment", (t: Tx) => t.blogComment.count],
    ["conversation", (t: Tx) => t.conversation.count],
  ])("a remaining %s keeps the user row", async (_n, pick) => {
    const t = makeTx();
    pick(t).mockResolvedValue(1);
    const r = await run(t);
    expect(r.outcome).toBe("ANONYMIZED");
    expect(t.user.delete).not.toHaveBeenCalled();
  });

  it("collects the avatar blob URL for deletion, only when it is a blob URL", async () => {
    expect((await run(tx)).blobUrls).toContain(SNAP.image);
    const t = makeTx();
    t.booking.count.mockResolvedValue(1);
    const r = await run(t, full, { ...SNAP, image: "https://lh3.googleusercontent.com/a.jpg" });
    expect(r.blobUrls).toEqual([]);
  });

  it("is safe to run twice", async () => {
    await expect(run(tx)).resolves.toBeDefined();
    await expect(run(tx)).resolves.toBeDefined();
  });
});
