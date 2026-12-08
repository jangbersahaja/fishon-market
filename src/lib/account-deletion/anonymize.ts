import { Prisma } from "@prisma/client";
import type { DeletionPolicy } from "./policy";

/**
 * Anonymize one market account (design section 6.1).
 *
 * Runs inside ONE database transaction supplied by the caller. The `User` row
 * is KEPT (anonymized in place) while any row still needs it, because
 * `Booking.userId` is required with onDelete: Cascade; deleting the user would
 * delete their bookings. It is hard-deleted only when nothing depends on it.
 *
 * Financial facts of bookings (prices, fees, payment and refund fields, dates,
 * statuses, policy snapshots) are never written here. Every step is safe to
 * run twice. A policy value of null for an optional category means "do not
 * touch" (retain), never a default deletion.
 */

type Tx = Prisma.TransactionClient;

export const TOMBSTONE_DOMAIN = "deleted.invalid";
export const DELETED_USER_NAME = "Deleted user";
const REMOVED_TEXT = "[removed]";

export function tombstoneEmail(userId: string): string {
  return `deleted-${userId}@${TOMBSTONE_DOMAIN}`;
}

export function isTombstoneEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${TOMBSTONE_DOMAIN}`);
}

/** What we need to know about the account BEFORE its email/phone are wiped. */
export interface PurgeSnapshot {
  userId: string;
  email: string;
  phone: string | null;
  image: string | null;
}

export interface AnonymizeResult {
  outcome: "ANONYMIZED" | "HARD_DELETED";
  /** Blob URLs found in rows we removed or cleared (deleted after the commit). */
  blobUrls: string[];
  /** Rows touched per step. Counts only, never personal data. */
  counts: Record<string, number>;
}

const isBlobUrl = (u: unknown): u is string =>
  typeof u === "string" && u.includes("blob.vercel-storage.com");

type Participant = { name?: unknown; phone?: unknown; isBooker?: unknown };

export async function anonymizeMarketUser(
  tx: Tx,
  snap: PurgeSnapshot,
  policy: DeletionPolicy,
  now: Date
): Promise<AnonymizeResult> {
  const { userId } = snap;
  const email = snap.email.trim();
  const emailLower = email.toLowerCase();
  const tombstone = tombstoneEmail(userId);
  const cat = policy.categories;
  const counts: Record<string, number> = {};
  const blobUrls: string[] = [];
  const bump = (k: string, n: number) => {
    counts[k] = (counts[k] ?? 0) + n;
  };

  // ---- Bookings: keep the row and every financial field -------------------
  if (cat.bookingParticipants === "ANONYMIZE") {
    const bookings = await tx.booking.findMany({
      where: { userId },
      select: { id: true, guests: true },
    });
    for (const b of bookings) {
      const g = b.guests as { participants?: Participant[] } | null;
      if (!g || !Array.isArray(g.participants) || g.participants.length === 0) {
        continue;
      }
      const participants = g.participants.map((p) => ({
        name: DELETED_USER_NAME,
        phone: null,
        isBooker: p?.isBooker ?? false,
      }));
      await tx.booking.update({
        where: { id: b.id },
        data: { guests: { ...g, participants } as Prisma.InputJsonValue },
      });
      bump("bookingParticipants", 1);
    }
  }
  if (cat.bookingFreeText === "CLEAR") {
    const note = await tx.booking.updateMany({
      where: { userId, note: { not: null } },
      data: { note: null },
    });
    const reason = await tx.booking.updateMany({
      where: {
        userId,
        cancelledBy: "ANGLER",
        cancellationReason: { not: null },
      },
      data: { cancellationReason: null },
    });
    bump("bookingFreeText", note.count + reason.count);
  }

  // ---- Reviews -------------------------------------------------------------
  if (cat.reviews === "REMOVE") {
    const reviews = await tx.review.findMany({
      where: { userId },
      select: { photos: true, videos: true },
    });
    for (const r of reviews) {
      [...(r.photos ?? []), ...(r.videos ?? [])].forEach(
        (u) => isBlobUrl(u) && blobUrls.push(u)
      );
    }
    const del = await tx.review.deleteMany({ where: { userId } });
    bump("reviewsRemoved", del.count);
  }
  // KEEP_ANONYMOUS: nothing to do. The row carries no name; the author shows
  // as "Deleted user" because the user's name is replaced below.

  // ---- Chat ----------------------------------------------------------------
  const convs = await tx.conversation.findMany({
    where: { anglerId: userId },
    select: { id: true },
  });
  const convIds = convs.map((c) => c.id);

  const sender = await tx.message.updateMany({
    where: { senderType: "angler", senderId: userId },
    data: { senderName: DELETED_USER_NAME },
  });
  bump("messageSenderName", sender.count);

  if (cat.messageContent === "REDACT" && convIds.length > 0) {
    // Snapshots and metadata can hold names and phone numbers.
    const snaps = await tx.message.updateMany({
      where: { conversationId: { in: convIds } },
      data: { bookingSnapshot: Prisma.DbNull, metadata: Prisma.DbNull },
    });
    const own = await tx.message.updateMany({
      where: {
        conversationId: { in: convIds },
        senderType: "angler",
        senderId: userId,
      },
      data: { content: REMOVED_TEXT },
    });
    await tx.conversation.updateMany({
      where: { id: { in: convIds } },
      data: { lastMessagePreview: null },
    });
    bump("messageRedacted", snaps.count + own.count);
  }

  // ---- Delivery logs -------------------------------------------------------
  if (cat.emailLogs === "REDACT") {
    const r = await tx.emailLog.updateMany({
      where: {
        OR: [{ userId }, { to: { equals: email, mode: "insensitive" } }],
      },
      data: { to: tombstone, metadata: Prisma.DbNull, errorMessage: null },
    });
    bump("emailLogs", r.count);
  }
  if (cat.smsLogs === "REDACT") {
    const or: Prisma.SMSLogWhereInput[] = [{ userId }];
    if (snap.phone) or.push({ phone: snap.phone });
    const r = await tx.sMSLog.updateMany({
      where: { OR: or },
      data: {
        phone: "REDACTED",
        message: REMOVED_TEXT,
        requestPayload: Prisma.DbNull,
        responsePayload: Prisma.DbNull,
      },
    });
    bump("smsLogs", r.count);
  }

  // ---- Analytics: unlink, keep the aggregate event -------------------------
  if (cat.analytics === "UNLINK") {
    const a = await tx.analyticsEvent.updateMany({
      where: { userId },
      data: { userId: null },
    });
    const c = await tx.userCampaignInteraction.updateMany({
      where: { userId },
      data: { userId: null },
    });
    bump("analytics", a.count + c.count);
  }

  // ---- Newsletter (keyed by email, not by user) ----------------------------
  if (cat.newsletter === "DELETE") {
    const n = await tx.newsletterSubscription.deleteMany({
      where: { email: { equals: email, mode: "insensitive" } },
    });
    bump("newsletter", n.count);
  }

  // ---- Rows with no reason to survive --------------------------------------
  bump("favorites", (await tx.favorite.deleteMany({ where: { userId } })).count);
  bump(
    "notifications",
    (await tx.notification.deleteMany({ where: { userId } })).count
  );
  bump(
    "notificationPreferences",
    (await tx.notificationPreferences.deleteMany({ where: { userId } })).count
  );
  bump(
    "promoAssignments",
    (await tx.userPromoCodeAssignment.deleteMany({ where: { userId } })).count
  );
  bump("accounts", (await tx.account.deleteMany({ where: { userId } })).count);
  bump("sessions", (await tx.session.deleteMany({ where: { userId } })).count);
  // Payment sessions hold the full booking details (PII). The outstanding
  // check guarantees none is still open.
  bump(
    "paymentSessions",
    (await tx.paymentSession.deleteMany({ where: { userId } })).count
  );
  bump(
    "verificationCodes",
    (await tx.verificationCode.deleteMany({ where: { email: emailLower } }))
      .count
  );
  bump(
    "verificationTokens",
    (await tx.verificationToken.deleteMany({ where: { identifier: emailLower } }))
      .count
  );

  if (isBlobUrl(snap.image)) blobUrls.push(snap.image);

  // ---- The user row: keep (anonymized) or hard-delete -----------------------
  const [bookings, reviews, posts, comments, conversations] = await Promise.all([
    tx.booking.count({ where: { userId } }),
    tx.review.count({ where: { userId } }),
    tx.blogPost.count({ where: { authorId: userId } }),
    tx.blogComment.count({ where: { authorId: userId } }),
    tx.conversation.count({ where: { anglerId: userId } }),
  ]);

  if (bookings + reviews + posts + comments + conversations === 0) {
    await tx.user.delete({ where: { id: userId } });
    return { outcome: "HARD_DELETED", blobUrls, counts };
  }

  await tx.user.update({
    where: { id: userId },
    data: {
      email: tombstone,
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
      deletedAt: now,
      // Invalidates every JWT within the 5-minute recheck window.
      sessionVersion: { increment: 1 },
    },
  });
  return { outcome: "ANONYMIZED", blobUrls, counts };
}
