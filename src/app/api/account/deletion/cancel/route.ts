import {
  errorResponse,
  json,
  requireUserId,
} from "@/lib/account-deletion/http";
import { cancelDeletion } from "@/lib/account-deletion/service";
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
    return json(await cancelDeletion({ userId }));
  } catch (e) {
    return errorResponse(e);
  }
}
