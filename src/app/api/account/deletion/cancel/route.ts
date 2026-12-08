import { sendDeletionCancelledEmail } from "@/lib/account-deletion/emails";
import {
  errorResponse,
  json,
  requireUserId,
} from "@/lib/account-deletion/http";
import { cancelDeletion } from "@/lib/account-deletion/service";
import { prisma } from "@/lib/database/prisma";
import { connection } from "next/server";

/**
 * POST /api/account/deletion/cancel
 * Cancel the signed-in user's deletion request during the grace period.
 * 409 NOT_CANCELLABLE once the purge has started.
 */
export async function POST() {
  try {
    await connection();
    const userId = await requireUserId();
    const result = await cancelDeletion({ userId });

    // Confirmation email (R3.2). A failed email never undoes the cancel.
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, name: true },
      });
      if (user) {
        await sendDeletionCancelledEmail({
          to: user.email,
          userName: user.name,
          userId,
        });
      }
    } catch (mailError) {
      console.error(
        "[account-deletion] cancelled email failed:",
        mailError instanceof Error ? mailError.name : "unknown"
      );
    }

    return json(result);
  } catch (e) {
    return errorResponse(e);
  }
}
