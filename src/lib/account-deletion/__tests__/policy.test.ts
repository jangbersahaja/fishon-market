import { describe, expect, it } from "vitest";
import {
  DELETION_POLICY,
  assertPolicyReady,
  canPurge,
  isPurgeEnabled,
  scheduledFor,
  type DeletionPolicy,
} from "../policy";

const complete: DeletionPolicy = {
  ...DELETION_POLICY,
  version: "test-1",
  postCompletionHoldDays: 14,
  categories: { ...DELETION_POLICY.categories, messageContent: "REDACT" },
};

describe("DELETION_POLICY (shipped defaults)", () => {
  it("uses a 30-day grace period", () => {
    expect(DELETION_POLICY.gracePeriodDays).toBe(30);
  });

  it("is NOT ready: required legal values are still null", () => {
    const r = assertPolicyReady(DELETION_POLICY);
    expect(r.ready).toBe(false);
    expect(r.missing).toEqual([
      "postCompletionHoldDays",
      "categories.messageContent",
    ]);
  });

  it("never invents a retention period", () => {
    expect(DELETION_POLICY.postCompletionHoldDays).toBeNull();
    expect(DELETION_POLICY.retainedRecordRetentionDays).toBeNull();
  });
});

describe("assertPolicyReady", () => {
  it("is ready once every required value is set", () => {
    expect(assertPolicyReady(complete)).toEqual({ ready: true, missing: [] });
  });

  it("reports only the keys that are still null", () => {
    const p: DeletionPolicy = { ...complete, postCompletionHoldDays: null };
    expect(assertPolicyReady(p).missing).toEqual(["postCompletionHoldDays"]);
  });

  it("treats 0 as a real value, not as missing", () => {
    const p: DeletionPolicy = { ...complete, postCompletionHoldDays: 0 };
    expect(assertPolicyReady(p).ready).toBe(true);
  });
});

describe("isPurgeEnabled", () => {
  it("is on only for the exact string 'true'", () => {
    expect(isPurgeEnabled({ ACCOUNT_DELETION_PURGE_ENABLED: "true" })).toBe(true);
    expect(isPurgeEnabled({ ACCOUNT_DELETION_PURGE_ENABLED: "TRUE" })).toBe(false);
    expect(isPurgeEnabled({ ACCOUNT_DELETION_PURGE_ENABLED: "1" })).toBe(false);
    expect(isPurgeEnabled({})).toBe(false);
  });
});

describe("canPurge (all three gates, R9.4)", () => {
  const open = {
    ACCOUNT_DELETION_PURGE_ENABLED: "true",
    ACCOUNT_DELETION_APPROVED_POLICY_VERSION: "test-1",
  };

  it("allows only when ready + enabled + version approved", () => {
    expect(canPurge(complete, open)).toEqual({
      allowed: true,
      reasons: [],
      missing: [],
    });
  });

  it("blocks the shipped policy even with the switch on and its version approved", () => {
    const d = canPurge(DELETION_POLICY, {
      ACCOUNT_DELETION_PURGE_ENABLED: "true",
      ACCOUNT_DELETION_APPROVED_POLICY_VERSION: DELETION_POLICY.version,
    });
    expect(d.allowed).toBe(false);
    expect(d.reasons).toEqual(["POLICY_INCOMPLETE"]);
  });

  it("blocks when purge is disabled", () => {
    const d = canPurge(complete, {
      ...open,
      ACCOUNT_DELETION_PURGE_ENABLED: "false",
    });
    expect(d.allowed).toBe(false);
    expect(d.reasons).toEqual(["PURGE_DISABLED"]);
  });

  it("blocks when the approved version does not match", () => {
    const d = canPurge(complete, {
      ...open,
      ACCOUNT_DELETION_APPROVED_POLICY_VERSION: "test-0",
    });
    expect(d.allowed).toBe(false);
    expect(d.reasons).toEqual(["POLICY_VERSION_NOT_APPROVED"]);
  });

  it("blocks when no version is approved at all", () => {
    const d = canPurge(complete, { ACCOUNT_DELETION_PURGE_ENABLED: "true" });
    expect(d.reasons).toContain("POLICY_VERSION_NOT_APPROVED");
  });

  it("reports every closed gate", () => {
    const d = canPurge(DELETION_POLICY, {});
    expect(d.reasons).toEqual([
      "POLICY_INCOMPLETE",
      "PURGE_DISABLED",
      "POLICY_VERSION_NOT_APPROVED",
    ]);
  });
});

describe("scheduledFor", () => {
  it("adds the grace period in days", () => {
    const from = new Date("2026-12-08T00:00:00.000Z");
    expect(scheduledFor(from, complete).toISOString()).toBe(
      "2027-01-07T00:00:00.000Z"
    );
  });
});
