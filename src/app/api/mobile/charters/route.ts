import { fetchCharters } from "@/lib/api/captain-api";
import {
  LIST_CACHE_CONTROL,
  toPublicCharter,
} from "@/lib/mobile/public-charter";
import { NextResponse } from "next/server";

/**
 * GET /api/mobile/charters
 *
 * Keyless, cached proxy of the captain public charter list so the mobile app
 * does not need FISHON_CAPTAIN_API_KEY. Public data only; no auth or session.
 */
export async function GET() {
  try {
    const charters = await fetchCharters();
    return NextResponse.json(
      { charters: charters.map(toPublicCharter) },
      { headers: { "Cache-Control": LIST_CACHE_CONTROL } }
    );
  } catch (error) {
    // Log the message only; never the request headers or API key.
    console.error(
      "[mobile/charters] upstream failure:",
      error instanceof Error ? error.message : "unknown error"
    );
    return NextResponse.json(
      { error: "Failed to load charters" },
      { status: 502 }
    );
  }
}
