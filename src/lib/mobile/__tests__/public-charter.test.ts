import { describe, expect, it } from "vitest";
import { isValidCharterId, toPublicCharter } from "../public-charter";

describe("isValidCharterId", () => {
  it("accepts cuids and safe ids", () => {
    expect(isValidCharterId("cmr69ooex0004jp04es02qknp")).toBe(true);
    expect(isValidCharterId("a_b-C9")).toBe(true);
    expect(isValidCharterId("x".repeat(64))).toBe(true);
  });

  it("rejects empty, too long, and unsafe ids", () => {
    expect(isValidCharterId("")).toBe(false);
    expect(isValidCharterId("x".repeat(65))).toBe(false);
    expect(isValidCharterId("../admin")).toBe(false);
    expect(isValidCharterId("a/b")).toBe(false);
    expect(isValidCharterId("a?x=1")).toBe(false);
    expect(isValidCharterId("a b")).toBe(false);
    expect(isValidCharterId("a%2Fb")).toBe(false);
    expect(isValidCharterId("a\nb")).toBe(false);
    expect(isValidCharterId(undefined)).toBe(false);
  });
});

const charter = {
  id: "c1",
  name: "Meerul",
  description: "desc",
  charterType: "SHARED",
  state: "Selangor",
  district: "Klang",
  startingPoint: "Jetty",
  postcode: "41000",
  latitude: 3.0,
  longitude: 101.4,
  pricingPlan: "BASIC",
  isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  ownerId: "user-1",
  captain: {
    id: "cap-1",
    displayName: "Capt M",
    firstName: "M",
    lastName: "L",
    phone: "+60123456789",
    email: "m@example.com",
    bio: "bio",
    avatarUrl: null,
    experienceYrs: 5,
  },
  boat: { id: "b1", name: "Boat", type: "X", lengthFt: 30, capacity: 8 },
  trips: [
    {
      id: "t1",
      name: "Half day",
      tripType: "HALF",
      price: 300,
      promoPrice: null,
      priceOverride: null,
      durationHours: 4,
      maxAnglers: 6,
      style: "SHARED",
      description: "",
      startTimes: [{ value: "07:00" }],
      species: [{ value: "Kerapu" }],
      techniques: [{ value: "Jigging" }],
    },
  ],
  media: [
    { id: "m1", url: "https://x/y.jpg", storageKey: "k", sortOrder: 0 },
  ],
  videos: [],
  amenities: [{ label: "Toilet" }],
  features: [{ label: "GPS" }],
  pickup: { available: false, fee: null, notes: null, areas: [] },
  schedule: { type: "WEEKENDS", operationalDays: [0, 6] },
  unavailability: [
    {
      startDate: "2026-12-01",
      endDate: "2026-12-02",
      isAllDay: true,
      reason: null,
    },
  ],
};

describe("toPublicCharter", () => {
  it("removes personal and internal keys at any depth", () => {
    const out = toPublicCharter(charter) as typeof charter;
    expect(out).not.toHaveProperty("ownerId");
    expect(out.captain).not.toHaveProperty("phone");
    expect(out.captain).not.toHaveProperty("email");
  });

  it("strips nested phone/backupPhone/userId keys", () => {
    const out = toPublicCharter({
      a: [{ backupPhone: "1", userId: "u", keep: 1 }],
    }) as { a: Array<Record<string, unknown>> };
    expect(out.a[0]).toEqual({ keep: 1 });
  });

  it("keeps every field of the public contract unchanged", () => {
    const out = toPublicCharter(charter) as typeof charter;
    for (const key of [
      "id",
      "name",
      "description",
      "charterType",
      "state",
      "district",
      "startingPoint",
      "postcode",
      "latitude",
      "longitude",
      "pricingPlan",
      "isActive",
      "trips",
      "media",
      "videos",
      "boat",
      "amenities",
      "features",
      "schedule",
      "unavailability",
      "pickup",
      "createdAt",
    ] as const) {
      expect(out[key]).toEqual(charter[key]);
    }
    const { phone, email, ...captainKept } = charter.captain;
    void phone;
    void email;
    expect(out.captain).toEqual(captainKept);
  });

  it("does not mutate its input", () => {
    const copy = JSON.parse(JSON.stringify(charter));
    toPublicCharter(charter);
    expect(charter).toEqual(copy);
  });
});
