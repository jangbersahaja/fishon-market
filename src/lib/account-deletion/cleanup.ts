import { prisma } from "@/lib/database/prisma";
import { del, list } from "@vercel/blob";

/**
 * Work that cannot be part of the database transaction: deleting files from
 * Vercel Blob and revoking Google OAuth tokens. Blob cleanup is tracked on the
 * request (`pendingCleanup`) and retried by later worker runs. Token
 * revocation is best-effort and never persisted (we do not store secrets).
 */

export interface PendingCleanup {
  /** Delete every blob under these prefixes (e.g. user-avatars/<id>/). */
  blobPrefixes?: string[];
  /** Delete these exact blob URLs. */
  blobUrls?: string[];
}

export const avatarPrefix = (userId: string) => `user-avatars/${userId}/`;

const CHUNK = 100;

async function listUrls(prefix: string): Promise<string[]> {
  const urls: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, cursor, limit: 1000 });
    page.blobs.forEach((b) => urls.push(b.url));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return urls;
}

async function delChunks(urls: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (let i = 0; i < urls.length; i += CHUNK) {
    const chunk = urls.slice(i, i + CHUNK);
    try {
      await del(chunk);
    } catch {
      failed.push(...chunk);
    }
  }
  return failed;
}

/**
 * Delete what we can. Returns what is LEFT to retry, or null when done.
 * Never throws: a blob outage must not undo or block a finished purge.
 */
export async function runBlobCleanup(
  p: PendingCleanup
): Promise<PendingCleanup | null> {
  const remainingPrefixes: string[] = [];
  const remainingUrls = new Set<string>();

  for (const url of await delChunks([...new Set(p.blobUrls ?? [])])) {
    remainingUrls.add(url);
  }

  for (const prefix of p.blobPrefixes ?? []) {
    try {
      const urls = await listUrls(prefix);
      const failed = await delChunks(urls);
      if (failed.length > 0) remainingPrefixes.push(prefix);
    } catch {
      remainingPrefixes.push(prefix);
    }
  }

  if (remainingPrefixes.length === 0 && remainingUrls.size === 0) return null;
  return {
    ...(remainingPrefixes.length ? { blobPrefixes: remainingPrefixes } : {}),
    ...(remainingUrls.size ? { blobUrls: [...remainingUrls] } : {}),
  };
}

/**
 * Revoke the user's Google tokens (call BEFORE the Account rows are deleted).
 * Best effort: failures are counted, not retried. Returns how many were revoked.
 */
export async function revokeGoogleTokensFor(userId: string): Promise<number> {
  const accounts = await prisma.account.findMany({
    where: { userId, provider: "google" },
    select: { access_token: true, refresh_token: true },
  });
  let revoked = 0;
  for (const a of accounts) {
    for (const token of [a.refresh_token, a.access_token]) {
      if (!token) continue;
      try {
        const res = await fetch("https://oauth2.googleapis.com/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token }).toString(),
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) revoked++;
      } catch {
        // best effort
      }
    }
  }
  return revoked;
}
