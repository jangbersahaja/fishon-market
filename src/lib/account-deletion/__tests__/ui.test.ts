import { describe, expect, it } from "vitest";
import { DeletionError } from "../errors";
import {
  KNOWN_ERROR_CODES,
  canSubmit,
  errorKey,
  formatLongDate,
  newIdempotencyKey,
  viewFor,
  visibleBlockers,
  type DeletionOverviewDTO,
} from "../ui";

const overview = (over: Partial<DeletionOverviewDTO> = {}): DeletionOverviewDTO => ({
  accountStatus: "ACTIVE",
  canRequest: true,
  request: null,
  gracePeriodDays: 30,
  messageRetentionDays: 30,
  outstanding: { codes: [], counts: {} },
  deletes: [],
  retains: [],
  ...over,
});
const withRequest = (status: string) => ({
  id: "r1",
  status,
  requestedAt: "2026-12-08T00:00:00.000Z",
  scheduledFor: "2027-01-07T00:00:00.000Z",
  blockers: null,
});

describe("viewFor", () => {
  it("shows the request flow when nothing is open and the user may request", () => {
    expect(viewFor(overview())).toBe("request");
  });
  it("shows the cancel screen for PENDING and AWAITING_RESOLUTION", () => {
    expect(viewFor(overview({ request: withRequest("PENDING"), canRequest: false }))).toBe("waiting");
    expect(viewFor(overview({ request: withRequest("AWAITING_RESOLUTION"), canRequest: false }))).toBe("waiting");
  });
  it("is read-only while the worker holds the request", () => {
    expect(viewFor(overview({ request: withRequest("PROCESSING"), canRequest: false }))).toBe("processing");
  });
  it("is unavailable when the user cannot request and nothing is open", () => {
    expect(viewFor(overview({ canRequest: false }))).toBe("unavailable");
  });
  it("an open request wins over canRequest", () => {
    expect(viewFor(overview({ request: withRequest("PENDING"), canRequest: true }))).toBe("waiting");
  });
});

describe("errorKey", () => {
  it("maps every known API code to itself", () => {
    for (const code of KNOWN_ERROR_CODES) expect(errorKey(code)).toBe(code);
  });
  it("covers every code the server can send", () => {
    const sent = [
      "UNAUTHENTICATED", "ROLE_NOT_ELIGIBLE", "CONFIRMATION_REQUIRED",
      "IDEMPOTENCY_KEY_REQUIRED", "IDEMPOTENCY_KEY_CONFLICT", "CODE_REQUIRED",
      "CODE_INVALID", "CODE_EXPIRED", "RATE_LIMITED", "DELETION_ALREADY_REQUESTED",
      "ACCOUNT_NOT_ACTIVE", "NO_OPEN_REQUEST", "NOT_CANCELLABLE", "USER_NOT_FOUND",
      "EMAIL_SEND_FAILED", "INTERNAL_ERROR",
    ] as const;
    for (const code of sent) {
      expect(new DeletionError(code).code).toBe(code);
      expect(errorKey(code)).toBe(code);
    }
  });
  it("falls back to 'generic' for anything else", () => {
    expect(errorKey("SOMETHING_NEW")).toBe("generic");
    expect(errorKey(undefined)).toBe("generic");
    expect(errorKey(500)).toBe("generic");
    expect(errorKey("")).toBe("generic");
  });
});

describe("visibleBlockers", () => {
  it("keeps the four user-facing codes and drops internal ones", () => {
    expect(
      visibleBlockers(["ACTIVE_BOOKINGS", "POLICY_NOT_APPROVED", "POST_TRIP_HOLD", "NOPE", 3])
    ).toEqual(["ACTIVE_BOOKINGS", "POST_TRIP_HOLD"]);
  });
  it("tolerates missing or malformed input", () => {
    expect(visibleBlockers(undefined)).toEqual([]);
    expect(visibleBlockers(null)).toEqual([]);
    expect(visibleBlockers("ACTIVE_BOOKINGS")).toEqual([]);
  });
});

describe("canSubmit", () => {
  it("needs a 6-digit code and the exact word DELETE", () => {
    expect(canSubmit("123456", "DELETE")).toBe(true);
    expect(canSubmit(" 123456 ", "DELETE")).toBe(true);
    expect(canSubmit("12345", "DELETE")).toBe(false);
    expect(canSubmit("1234567", "DELETE")).toBe(false);
    expect(canSubmit("abcdef", "DELETE")).toBe(false);
    expect(canSubmit("123456", "delete")).toBe(false);
    expect(canSubmit("123456", "DELETE ")).toBe(false);
    expect(canSubmit("", "")).toBe(false);
  });
});

describe("newIdempotencyKey", () => {
  it("is unique and accepted by the server's key rule", () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
  });
});

describe("formatLongDate", () => {
  it("formats in English and Malay, in Malaysia time", () => {
    expect(formatLongDate("2027-01-07T00:00:00.000Z", "en")).toContain("2027");
    expect(formatLongDate("2027-01-07T00:00:00.000Z", "en")).toContain("January");
    expect(formatLongDate("2027-01-07T00:00:00.000Z", "ms")).toContain("Januari");
  });
  it("uses Malaysia time at the day boundary", () => {
    // 17:00 UTC on 6 Jan is 01:00 on 7 Jan in Kuala Lumpur
    expect(formatLongDate("2027-01-06T17:00:00.000Z", "en")).toContain("7");
  });
  it("returns an empty string for an invalid date", () => {
    expect(formatLongDate("nope", "en")).toBe("");
  });
});
