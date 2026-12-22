import { prisma } from "@/lib/database/prisma";
import { createHmac, randomInt, timingSafeEqual } from "crypto";
import { DeletionError } from "./errors";

/**
 * Account-deletion confirmation codes.
 *
 * Stored in VerificationCode with their own `type`, so the login flow
 * (`validateTac`, which only matches type "TAC") can never accept one, and a
 * login code can never confirm a deletion. Only a keyed hash is stored, never
 * the code. Wrong attempts are counted as extra rows of FAIL_TYPE so no schema
 * change is needed.
 */
export const CODE_TYPE = "ACCOUNT_DELETION_CODE";
export const FAIL_TYPE = "ACCOUNT_DELETION_CODE_FAIL";

export const CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_CODE_REQUESTS = 3; // per window
export const MAX_WRONG_ATTEMPTS = 5; // per window

function secret(): string {
  return (
    process.env.ACCOUNT_DELETION_CODE_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    "deletion-dev-secret"
  );
}

/** Keyed hash bound to the email, so a stolen row is useless on its own. */
export function hashDeletionCode(email: string, code: string): string {
  return createHmac("sha256", secret())
    .update(`${email.trim().toLowerCase()}|${code}`)
    .digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function generateDeletionCode(): string {
  return String(randomInt(100000, 1000000));
}

export interface IssuedCode {
  code: string; // plain code, to be emailed once and never stored or logged
  sentAt: number;
  expiresAt: number;
}

/** Create a new code. Throws RATE_LIMITED after 3 in 15 minutes. */
export async function issueDeletionCode(
  email: string,
  now: Date = new Date()
): Promise<IssuedCode> {
  const normalized = email.trim().toLowerCase();
  const since = new Date(now.getTime() - RATE_WINDOW_MS);

  const recent = await prisma.verificationCode.count({
    where: { email: normalized, type: CODE_TYPE, createdAt: { gte: since } },
  });
  if (recent >= MAX_CODE_REQUESTS) throw new DeletionError("RATE_LIMITED");

  const code = generateDeletionCode();
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS);

  await prisma.verificationCode.create({
    data: {
      email: normalized,
      code: hashDeletionCode(normalized, code),
      type: CODE_TYPE,
      expiresAt,
    },
  });

  return { code, sentAt: now.getTime(), expiresAt: expiresAt.getTime() };
}

/**
 * Check a submitted code and consume it.
 * Throws CODE_REQUIRED, RATE_LIMITED, CODE_INVALID or CODE_EXPIRED.
 */
export async function verifyDeletionCode(
  email: string,
  submitted: string,
  now: Date = new Date()
): Promise<void> {
  const normalized = email.trim().toLowerCase();
  const code = String(submitted ?? "").trim();
  if (!/^\d{6}$/.test(code)) throw new DeletionError("CODE_REQUIRED");

  const since = new Date(now.getTime() - RATE_WINDOW_MS);
  const wrong = await prisma.verificationCode.count({
    where: { email: normalized, type: FAIL_TYPE, createdAt: { gte: since } },
  });
  if (wrong >= MAX_WRONG_ATTEMPTS) throw new DeletionError("RATE_LIMITED");

  const latest = await prisma.verificationCode.findFirst({
    where: { email: normalized, type: CODE_TYPE, usedAt: null },
    orderBy: { createdAt: "desc" },
  });

  const matches =
    !!latest && safeEqualHex(latest.code, hashDeletionCode(normalized, code));

  if (!latest || !matches) {
    await prisma.verificationCode.create({
      data: {
        email: normalized,
        code: "x",
        type: FAIL_TYPE,
        expiresAt: new Date(now.getTime() + RATE_WINDOW_MS),
      },
    });
    throw new DeletionError("CODE_INVALID");
  }

  if (latest.expiresAt.getTime() <= now.getTime()) {
    throw new DeletionError("CODE_EXPIRED");
  }

  // Single use. updateMany so two racing submissions cannot both succeed.
  const used = await prisma.verificationCode.updateMany({
    where: { id: latest.id, usedAt: null },
    data: { usedAt: now },
  });
  if (used.count !== 1) throw new DeletionError("CODE_INVALID");
}
