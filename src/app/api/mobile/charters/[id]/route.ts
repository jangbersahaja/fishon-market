import { fetchCharterById } from "@/lib/api/captain-api";
import {
  DETAIL_CACHE_CONTROL,
  isValidCharterId,
  toPublicCharter,
} from "@/lib/mobile/public-charter";
import { NextResponse } from "next/server";

/**
 * GET /api/mobile/charters/[id]
 *
 * Keyless, cached proxy of one captain public charter. Public data only; no
 * auth or session. The id is validated because it is interpolated into the
 * upstream URL.
 */
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;

  if (!isValidCharterId(id)) {
    return NextResponse.json({ error: "Invalid charter id" }, { status: 400 });
  }

  try {
    // fetchCharterById returns null when the upstream URL is not configured.
    // That is a server fault, not a missing charter.
    if (!process.env.FISHON_CAPTAIN_API_URL) {
      throw new Error("FISHON_CAPTAIN_API_URL not configured");
    }

    const charter = await fetchCharterById(id, { revalidate: 60 });

    if (!charter) {
      return NextResponse.json(
        { error: "Charter not found" },
        { status: 404 }
      );
    }

    return NextResponse.json(
      { charter: toPublicCharter(charter) },
      { headers: { "Cache-Control": DETAIL_CACHE_CONTROL } }
    );
  } catch (error) {
    console.error(
      "[mobile/charters/:id] upstream failure:",
      error instanceof Error ? error.message : "unknown error"
    );
    return NextResponse.json(
      { error: "Failed to load charter" },
      { status: 502 }
    );
  }
}
