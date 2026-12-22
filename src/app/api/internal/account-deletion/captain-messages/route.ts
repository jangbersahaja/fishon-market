import { prisma } from "@/lib/database/prisma";
import { timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";

/**
 * POST /api/internal/account-deletion/captain-messages
 *
 * Called by fishon-captain after it anonymizes a captain account. Replaces the
 * captain's display-name snapshot on market chat messages. Only touches
 * messages sent by that captain. Auth: x-captain-api-secret.
 *
 * Body: { captainUserId: string }
 */
function secretMatches(header: string | null): boolean {
  const secret = process.env.CAPTAIN_API_SECRET;
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const DELETED_CAPTAIN_NAME = "Deleted captain";

export async function POST(req: Request) {
  if (!secretMatches(req.headers.get("x-captain-api-secret"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    captainUserId?: unknown;
  };
  const id = body.captainUserId;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return NextResponse.json(
      { error: "captainUserId required" },
      { status: 400 }
    );
  }

  try {
    const r = await prisma.message.updateMany({
      where: { senderType: "captain", senderId: id },
      data: { senderName: DELETED_CAPTAIN_NAME },
    });
    return NextResponse.json({ updated: r.count });
  } catch (e) {
    console.error(
      "[account-deletion] captain-messages failed:",
      e instanceof Error ? e.name : "unknown"
    );
    return NextResponse.json({ error: "Failed" }, { status: 500 });
  }
}
