import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchCharters, fetchCharterById } = vi.hoisted(() => ({
  fetchCharters: vi.fn(),
  fetchCharterById: vi.fn(),
}));

vi.mock("@/lib/api/captain-api", () => ({ fetchCharters, fetchCharterById }));

import { GET as getDetail } from "../charters/[id]/route";
import { GET as getList } from "../charters/route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = () => new Request("http://localhost/api/mobile/charters");

describe("GET /api/mobile/charters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns charters with phone stripped and the list cache header", async () => {
    fetchCharters.mockResolvedValue([
      { id: "c1", ownerId: "u1", captain: { id: "p1", phone: "123" } },
    ]);
    const res = await getList();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=600"
    );
    expect(await res.json()).toEqual({
      charters: [{ id: "c1", captain: { id: "p1" } }],
    });
  });

  it("returns 502 when upstream fails", async () => {
    fetchCharters.mockRejectedValue(new Error("boom"));
    const res = await getList();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Failed to load charters" });
  });
});

describe("GET /api/mobile/charters/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.FISHON_CAPTAIN_API_URL = "https://captain.example";
  });

  it("returns 400 for an invalid id without calling upstream", async () => {
    const res = await getDetail(req(), ctx("../x"));
    expect(res.status).toBe(400);
    expect(fetchCharterById).not.toHaveBeenCalled();
  });

  it("returns the charter with the detail cache header and a 60s revalidate", async () => {
    fetchCharterById.mockResolvedValue({
      id: "c1",
      ownerId: "u1",
      captain: { id: "p1", phone: "123" },
    });
    const res = await getDetail(req(), ctx("c1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=60, stale-while-revalidate=300"
    );
    expect(fetchCharterById).toHaveBeenCalledWith("c1", { revalidate: 60 });
    expect(await res.json()).toEqual({
      charter: { id: "c1", captain: { id: "p1" } },
    });
  });

  it("returns 404 when the charter does not exist", async () => {
    fetchCharterById.mockResolvedValue(null);
    const res = await getDetail(req(), ctx("missing"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Charter not found" });
  });

  it("returns 502 when upstream fails", async () => {
    fetchCharterById.mockRejectedValue(new Error("boom"));
    const res = await getDetail(req(), ctx("c1"));
    expect(res.status).toBe(502);
  });

  it("returns 502 when the upstream URL is not configured", async () => {
    delete process.env.FISHON_CAPTAIN_API_URL;
    const res = await getDetail(req(), ctx("c1"));
    expect(res.status).toBe(502);
    expect(fetchCharterById).not.toHaveBeenCalled();
  });
});
