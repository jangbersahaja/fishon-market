import { prisma } from "@/lib/database/prisma";
import { logger } from "@/lib/logger";
import { Prisma } from "@prisma/client";
import { anonymizeMarketUser } from "./anonymize";
import {
  avatarPrefix,
  revokeGoogleTokensFor,
  runBlobCleanup,
  type PendingCleanup,
} from "./cleanup";
import {
  sendDeletionCompletedEmail,
  sendDeletionPostponedEmail,
} from "./emails";
import { getOutstandingItems } from "./outstanding";
import {
  canPurge,
  chatDeleteDate,
  DELETION_POLICY,
  type DeletionPolicy,
} from "./policy";

/**
 * Daily purge worker (design section 9).
 *
 * For each request whose grace period is over: take a lease, check for open
 * bookings/refunds/payments, check the three policy gates, then anonymize in
 * ONE transaction. Until legal approves the policy and the operator enables
 * purge, it only does a DRY RUN: it counts what it would touch, writes nothing
 * to the account, and leaves the request AWAITING_RESOLUTION.
 *
 * Summaries and logs hold ids and counts only, never personal data.
 */

export const LEASE_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
/** Stop taking new requests after this long, to stay inside the function limit. */
const TIME_BUDGET_MS = 45_000;

export interface WorkerOptions {
  limit?: number;
  now?: Date;
  policy?: DeletionPolicy;
  env?: Record<string, string | undefined>;
}

export interface WorkerSummary {
  /** true when at least one request was only counted, not purged */
  dryRun: boolean;
  considered: number;
  skipped: number;
  postponed: number;
  blockedByPolicy: number;
  completed: number;
  failed: number;
  cleanupRetried: number;
  /** Purged accounts whose chat was deleted on this run (after the delay). */
  chatsDeleted: number;
}

type RequestRow = {
  id: string;
  userId: string;
  attemptCount: number;
  postponedNoticeSentAt: Date | null;
};

function errorCode(e: unknown): string {
  const prismaCode = (e as { code?: unknown })?.code;
  if (typeof prismaCode === "string") return prismaCode.slice(0, 100);
  return (e instanceof Error ? e.name : "UnknownError").slice(0, 100);
}

/** What a purge would touch, as counts. Used for the dry run. */
async function dryRunCounts(userId: string): Promise<Record<string, number>> {
  const [favorites, notifications, bookings, reviews, conversations] =
    await Promise.all([
      prisma.favorite.count({ where: { userId } }),
      prisma.notification.count({ where: { userId } }),
      prisma.booking.count({ where: { userId } }),
      prisma.review.count({ where: { userId } }),
      prisma.conversation.count({ where: { anglerId: userId } }),
    ]);
  return { favorites, notifications, bookings, reviews, conversations };
}

async function release(
  r: RequestRow,
  now: Date,
  blockers: Prisma.InputJsonValue
) {
  await prisma.accountDeletionRequest.update({
    where: { id: r.id },
    data: {
      status: "AWAITING_RESOLUTION",
      blockers,
      lastCheckedAt: now,
      leaseUntil: null,
      lastErrorCode: null,
    },
  });
}

async function fail(r: RequestRow, now: Date, e: unknown) {
  const attempts = r.attemptCount + 1;
  const giveUp = attempts >= MAX_ATTEMPTS;
  await prisma.accountDeletionRequest.update({
    where: { id: r.id },
    data: {
      status: giveUp ? "FAILED" : "AWAITING_RESOLUTION",
      attemptCount: attempts,
      lastErrorCode: errorCode(e),
      lastCheckedAt: now,
      leaseUntil: null,
    },
  });
  if (giveUp) {
    // Staff alert hook: one stable event name, ids only.
    logger.error("account_deletion_failed", {
      requestId: r.id,
      code: errorCode(e),
    });
  }
}

export async function processAccountDeletions(
  opts: WorkerOptions = {}
): Promise<WorkerSummary> {
  const startedAt = Date.now();
  const now = opts.now ?? new Date();
  const policy = opts.policy ?? DELETION_POLICY;
  const decision = canPurge(policy, opts.env ?? process.env);
  const limit = opts.limit ?? 20;

  const summary: WorkerSummary = {
    dryRun: false,
    considered: 0,
    skipped: 0,
    postponed: 0,
    blockedByPolicy: 0,
    completed: 0,
    failed: 0,
    cleanupRetried: 0,
    chatsDeleted: 0,
  };

  const candidates = await prisma.accountDeletionRequest.findMany({
    where: {
      OR: [
        { status: "PENDING", scheduledFor: { lte: now } },
        { status: "AWAITING_RESOLUTION" },
      ],
    },
    orderBy: [
      { lastCheckedAt: { sort: "asc", nulls: "first" } },
      { requestedAt: "asc" },
    ],
    take: limit,
    select: {
      id: true,
      userId: true,
      attemptCount: true,
      postponedNoticeSentAt: true,
    },
  });

  for (const c of candidates) {
    if (Date.now() - startedAt > TIME_BUDGET_MS) break;
    summary.considered++;

    // Take the lease. Two overlapping runs cannot both match.
    const leased = await prisma.accountDeletionRequest.updateMany({
      where: {
        id: c.id,
        status: { in: ["PENDING", "AWAITING_RESOLUTION"] },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
      },
      data: {
        status: "PROCESSING",
        leaseUntil: new Date(now.getTime() + LEASE_MS),
      },
    });
    if (leased.count !== 1) {
      summary.skipped++;
      continue;
    }

    try {
      // 1. Anything still open? Then wait.
      const open = await getOutstandingItems(c.userId, now, {
        mode: "purge",
        policy,
      });
      if (open.codes.length > 0) {
        await release(c, now, { codes: open.codes, counts: open.counts });
        summary.postponed++;
        await notifyPostponedOnce(c, open.codes, now);
        continue;
      }

      // 2. Policy gates. Not open yet: count what we WOULD do and stop.
      if (!decision.allowed) {
        const counts = await dryRunCounts(c.userId);
        logger.info("account_deletion_dry_run", {
          requestId: c.id,
          reasons: decision.reasons,
          missing: decision.missing,
          counts,
        });
        await release(c, now, {
          codes: ["POLICY_NOT_APPROVED"],
          counts: {},
          reasons: decision.reasons,
          missing: decision.missing,
        });
        summary.blockedByPolicy++;
        summary.dryRun = true;
        continue;
      }

      // 3. Purge.
      await purgeOne(c, policy, now);
      summary.completed++;
    } catch (e) {
      summary.failed++;
      await fail(c, now, e).catch((err) =>
        logger.error("account_deletion_fail_update_failed", {
          requestId: c.id,
          code: errorCode(err),
        })
      );
    }
  }

  summary.cleanupRetried = await retryPendingCleanup();

  // Irreversible, so it sits behind the same gates as the purge itself.
  if (decision.allowed) summary.chatsDeleted = await deleteDueChats(now);
  return summary;
}

async function notifyPostponedOnce(
  r: RequestRow,
  codes: string[],
  now: Date
): Promise<void> {
  if (r.postponedNoticeSentAt) return;
  try {
    const user = await prisma.user.findUnique({
      where: { id: r.userId },
      select: { email: true, name: true },
    });
    if (!user) return;
    await sendDeletionPostponedEmail({
      to: user.email,
      userName: user.name,
      codes,
      userId: r.userId,
    });
    await prisma.accountDeletionRequest.update({
      where: { id: r.id },
      data: { postponedNoticeSentAt: now },
    });
  } catch (e) {
    // Not fatal: the next run tries again because the timestamp is unset.
    logger.warn("account_deletion_postponed_email_failed", {
      requestId: r.id,
      code: errorCode(e),
    });
  }
}

async function purgeOne(
  r: RequestRow,
  policy: DeletionPolicy,
  now: Date
): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: r.userId },
    select: {
      id: true,
      email: true,
      name: true,
      phone: true,
      image: true,
      accountStatus: true,
    },
  });

  // Already gone (an earlier run finished the account but not the request).
  if (!user || user.accountStatus === "DELETED") {
    await prisma.accountDeletionRequest.update({
      where: { id: r.id },
      data: {
        status: "COMPLETED",
        outcome: user ? "ANONYMIZED" : "HARD_DELETED",
        completedAt: now,
        policyVersion: policy.version,
        reason: null,
        blockers: Prisma.DbNull,
        leaseUntil: null,
        lastCheckedAt: now,
        lastErrorCode: null,
      },
    });
    return;
  }

  // Held in memory only, for the farewell email after the data is gone.
  const original = { email: user.email, name: user.name };

  // Before the Account rows are deleted. Best effort.
  await revokeGoogleTokensFor(user.id).catch(() => 0);

  const result = await prisma.$transaction(
    async (tx) => {
      const out = await anonymizeMarketUser(
        tx,
        {
          userId: user.id,
          email: user.email,
          phone: user.phone,
          image: user.image,
        },
        policy,
        now
      );
      await tx.accountDeletionRequest.update({
        where: { id: r.id },
        data: {
          status: "COMPLETED",
          outcome: out.outcome,
          completedAt: now,
          policyVersion: policy.version,
          // When the chat is due for deletion (null unless DELETE_LATER).
          chatDeleteAfter: chatDeleteDate(now, policy),
          reason: null, // free text the user typed
          blockers: Prisma.DbNull,
          leaseUntil: null,
          lastCheckedAt: now,
          lastErrorCode: null,
        },
      });
      return out;
    },
    { timeout: 30_000, maxWait: 10_000 }
  );

  // After the commit: files, then the farewell email. Neither can undo the purge.
  const todo: PendingCleanup = {
    blobPrefixes: [avatarPrefix(r.userId)],
    blobUrls: result.blobUrls,
  };
  const left = await runBlobCleanup(todo);
  if (left) {
    await prisma.accountDeletionRequest.update({
      where: { id: r.id },
      data: { pendingCleanup: left as Prisma.InputJsonValue },
    });
  }

  try {
    await sendDeletionCompletedEmail({
      to: original.email,
      userName: original.name,
      chatRemovedInDays:
        chatDeleteDate(now, policy) !== null
          ? policy.messageRetentionDaysAfterDeletion
          : null,
    });
  } catch (e) {
    logger.warn("account_deletion_completed_email_failed", {
      requestId: r.id,
      code: errorCode(e),
    });
  }

  logger.info("account_deletion_completed", {
    requestId: r.id,
    outcome: result.outcome,
    counts: result.counts,
  });
}

/**
 * Delete the chat of accounts purged long enough ago (policy DELETE_LATER).
 * Messages go first, then the conversations, in one transaction per account.
 * A conversation is the angler's own thread about one booking, so the captain
 * loses that thread too. The booking itself is not touched.
 */
async function deleteDueChats(now: Date): Promise<number> {
  const due = await prisma.accountDeletionRequest.findMany({
    where: {
      status: "COMPLETED",
      chatDeletedAt: null,
      chatDeleteAfter: { lte: now },
    },
    take: 10,
    select: { id: true, userId: true },
  });

  let n = 0;
  for (const row of due) {
    try {
      await prisma.$transaction(async (tx) => {
        await tx.message.deleteMany({
          where: { conversation: { anglerId: row.userId } },
        });
        await tx.conversation.deleteMany({ where: { anglerId: row.userId } });
        await tx.accountDeletionRequest.update({
          where: { id: row.id },
          data: { chatDeletedAt: now },
        });
      });
      n++;
      logger.info("account_deletion_chat_deleted", { requestId: row.id });
    } catch (e) {
      // Not fatal: chatDeletedAt stays null, so the next run tries again.
      logger.warn("account_deletion_chat_delete_failed", {
        requestId: row.id,
        code: errorCode(e),
      });
    }
  }
  return n;
}

/** Retry blob cleanup that failed after an earlier, completed purge. */
async function retryPendingCleanup(): Promise<number> {
  const rows = await prisma.accountDeletionRequest.findMany({
    where: { status: "COMPLETED", pendingCleanup: { not: Prisma.DbNull } },
    take: 10,
    select: { id: true, pendingCleanup: true },
  });
  let n = 0;
  for (const row of rows) {
    try {
      const left = await runBlobCleanup(row.pendingCleanup as PendingCleanup);
      await prisma.accountDeletionRequest.update({
        where: { id: row.id },
        data: {
          pendingCleanup: left
            ? (left as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
      });
      n++;
    } catch (e) {
      logger.warn("account_deletion_cleanup_retry_failed", {
        requestId: row.id,
        code: errorCode(e),
      });
    }
  }
  return n;
}
