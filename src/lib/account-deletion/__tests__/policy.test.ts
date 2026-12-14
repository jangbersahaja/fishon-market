import { describe, expect, it } from "vitest";
import {
  DELETION_POLICY,
  assertPolicyReady,
  canPurge,
  chatDeleteDate,
  isPurgeEnabled,
  scheduledFor,
  type DeletionPolicy,
} from "../policy";

const DAY = 24 * 60 * 60 * 1000;

const complete: DeletionPolicy = {
  ...DELETION_POLICY,
  version: "test-1",
  postCompletionHoldDays: 14,
  messageRetentionDaysAfterDeletion: null,
  categories: { ...DELETION_POLICY.categories, messageContent: "REDACT" },
};

describe("DELETION_POLICY (shipped defaults)", () => {
  it("uses a 30-day grace period", () => {
    expect(DELETION_POLICY.gracePeriodDays).toBe(30);
  });

  it("records the owner's answers: no hold after a trip, chat removed 30 days after deletion", () => {
    expect(DELETION_POLICY.postCompletionHoldDays).toBe(0);
    expect(DELETION_POLICY.categories.messageContent).toBe("DELETE_LATER");
    expect(DELETION_POLICY.messageRetentionDaysAfterDeletion).toBe(30);
  });

  it("is complete, so only the operator switches stand between it and a purge", () => {
    expect(assertPolicyReady(DELETION_POLICY)).toEqual({ ready: true, missing: [] });
    expect(canPurge(DELETION_POLICY, {})).toMatchObject({
      allowed: false,
      reasons: ["PURGE_DISABLED", "POLICY_VERSION_NOT_APPROVED"],
    });
  });

  it("never invents a retention period for the records we keep", () => {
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
    const q: DeletionPolicy = {
      ...complete,
      categories: { ...complete.categories, messageContent: null },
    };
    expect(assertPolicyReady(q).missing).toEqual(["categories.messageContent"]);
  });

  it("treats 0 as a real value, not as missing", () => {
    const p: DeletionPolicy = { ...complete, postCompletionHoldDays: 0 };
    expect(assertPolicyReady(p).ready).toBe(true);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects a hold of %s days as not usable",
    (n) => {
      const p: DeletionPolicy = { ...complete, postCompletionHoldDays: n };
      expect(assertPolicyReady(p)).toEqual({
        ready: false,
        missing: ["postCompletionHoldDays"],
      });
    }
  );

  describe("DELETE_LATER needs its number of days", () => {
    const later = (days: number | null): DeletionPolicy => ({
      ...complete,
      messageRetentionDaysAfterDeletion: days,
      categories: { ...complete.categories, messageContent: "DELETE_LATER" },
    });

    it("is ready with a whole number of days, including 0", () => {
      expect(assertPolicyReady(later(30)).ready).toBe(true);
      expect(assertPolicyReady(later(0)).ready).toBe(true);
    });

    it.each([null, -5, 2.5, Number.NaN])("is not ready with %s", (days) => {
      expect(assertPolicyReady(later(days))).toEqual({
        ready: false,
        missing: ["messageRetentionDaysAfterDeletion"],
      });
    });

    it("ignores the days when the policy does not use DELETE_LATER", () => {
      expect(
        assertPolicyReady({ ...complete, messageRetentionDaysAfterDeletion: null }).ready
      ).toBe(true);
    });
  });
});

describe("chatDeleteDate", () => {
  const from = new Date("2027-02-01T00:00:00.000Z");
  const later = (days: number | null): DeletionPolicy => ({
    ...complete,
    messageRetentionDaysAfterDeletion: days,
    categories: { ...complete.categories, messageContent: "DELETE_LATER" },
  });

  it("is the purge time plus the configured days", () => {
    expect(chatDeleteDate(from, later(30))?.getTime()).toBe(from.getTime() + 30 * DAY);
    expect(chatDeleteDate(from, DELETION_POLICY)?.getTime()).toBe(from.getTime() + 30 * DAY);
  });

  it("is the purge time itself for 0 days", () => {
    expect(chatDeleteDate(from, later(0))?.getTime()).toBe(from.getTime());
  });

  it("is null when the chat is redacted or retained instead", () => {
    expect(chatDeleteDate(from, complete)).toBeNull();
    expect(
      chatDeleteDate(from, {
        ...complete,
        categories: { ...complete.categories, messageContent: "RETAIN" },
      })
    ).toBeNull();
  });

  it("is null when the days are missing or unusable", () => {
    expect(chatDeleteDate(from, later(null))).toBeNull();
    expect(chatDeleteDate(from, later(-1))).toBeNull();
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

  it("the shipped policy opens only when its own version is approved and purge is on", () => {
    const env = {
      ACCOUNT_DELETION_PURGE_ENABLED: "true",
      ACCOUNT_DELETION_APPROVED_POLICY_VERSION: DELETION_POLICY.version,
    };
    expect(canPurge(DELETION_POLICY, env).allowed).toBe(true);
    // An approval of an earlier version does not carry over.
    expect(
      canPurge(DELETION_POLICY, {
        ...env,
        ACCOUNT_DELETION_APPROVED_POLICY_VERSION: "2026-12-draft-1",
      }).reasons
    ).toEqual(["POLICY_VERSION_NOT_APPROVED"]);
  });

  it("blocks an incomplete policy even with the switch on and its version approved", () => {
    const incomplete: DeletionPolicy = { ...complete, postCompletionHoldDays: null };
    const d = canPurge(incomplete, open);
    expect(d.allowed).toBe(false);
    expect(d.reasons).toEqual(["POLICY_INCOMPLETE"]);
    expect(d.missing).toEqual(["postCompletionHoldDays"]);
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
    const incomplete: DeletionPolicy = { ...complete, postCompletionHoldDays: null };
    const d = canPurge(incomplete, {});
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
