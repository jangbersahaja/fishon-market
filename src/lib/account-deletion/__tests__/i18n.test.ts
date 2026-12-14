import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/database/prisma", () => ({ prisma: {} }));

import { BLOCKER_TEXT } from "../emails";
import { DELETION_POLICY } from "../policy";
import { DELETED_ITEMS, retainedItems } from "../service";
import { KNOWN_ERROR_CODES, USER_FACING_BLOCKERS } from "../ui";

/**
 * A missing translation key only fails at runtime, in the browser. These tests
 * make sure every key the screens and the API can use exists in BOTH languages.
 */
const load = (locale: string) =>
  JSON.parse(
    readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8")
  );
const messages = { en: load("en"), ms: load("ms") };
const LOCALES = ["en", "ms"] as const;

function leafKeys(obj: unknown, prefix = ""): string[] {
  if (Array.isArray(obj)) return [prefix];
  if (obj && typeof obj === "object") {
    return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
      leafKeys(v, prefix ? `${prefix}.${k}` : k)
    );
  }
  return [prefix];
}
const get = (o: any, path: string) =>
  path.split(".").reduce((acc, k) => acc?.[k], o);

describe.each(LOCALES)("account.deletion messages (%s)", (locale) => {
  const d = messages[locale].account.deletion;

  it("has a translated message for every API error code, plus a generic one", () => {
    for (const code of KNOWN_ERROR_CODES) {
      expect(d.errors[code], `errors.${code}`).toBeTruthy();
    }
    expect(d.errors.generic).toBeTruthy();
  });

  it("explains every blocker the user can see", () => {
    for (const code of USER_FACING_BLOCKERS) {
      expect(d.blockers[code], `blockers.${code}`).toBeTruthy();
    }
  });

  it("names every item the preview says is deleted or kept, and why", () => {
    for (const item of DELETED_ITEMS) expect(d.deletes[item], item).toBeTruthy();
    for (const r of retainedItems(DELETION_POLICY)) {
      expect(d.retains[r.item], r.item).toBeTruthy();
      expect(d.reasons[r.reason], r.reason).toBeTruthy();
    }
  });

  it("has no empty strings in the deletion block or the public page", () => {
    const m = messages[locale];
    const empties = [
      ...leafKeys(m.account.deletion).map((k) => `account.deletion.${k}`),
      ...leafKeys(m.deleteAccountPage).map((k) => `deleteAccountPage.${k}`),
    ].filter((full) => {
      const v = get(m, full);
      return typeof v === "string" ? v.trim() === "" : Array.isArray(v) && v.length === 0;
    });
    expect(empties).toEqual([]);
  });

  it("has the public-page lists the page renders", () => {
    const p = messages[locale].deleteAccountPage;
    for (const key of ["steps", "timeline", "deleted", "kept"]) {
      expect(Array.isArray(p[key]) && p[key].length > 0, key).toBe(true);
    }
  });

  it("has the two booking messages the payment form shows", () => {
    const cp = messages[locale].booking.paymentPreview.completePayment;
    expect(cp.accountPendingDeletion).toBeTruthy();
    expect(cp.charterUnavailable).toBeTruthy();
  });
});

describe("chat retention wording matches the policy", () => {
  const days = DELETION_POLICY.messageRetentionDaysAfterDeletion;

  it.each(LOCALES)("the public page states the configured number of days (%s)", (locale) => {
    const kept: string[] = messages[locale].deleteAccountPage.kept;
    expect(kept.some((s) => s.includes(String(days)))).toBe(true);
  });

  it.each(LOCALES)("the preview reason takes the day count as a placeholder (%s)", (locale) => {
    expect(messages[locale].account.deletion.reasons.dispute_window).toContain("{days}");
  });
});

describe("English and Malay stay in step", () => {
  it("account.deletion has the same keys in both languages", () => {
    expect(leafKeys(messages.ms.account.deletion).sort()).toEqual(
      leafKeys(messages.en.account.deletion).sort()
    );
  });

  it("deleteAccountPage has the same keys, and the same list lengths", () => {
    expect(leafKeys(messages.ms.deleteAccountPage).sort()).toEqual(
      leafKeys(messages.en.deleteAccountPage).sort()
    );
    for (const key of ["steps", "timeline", "deleted", "kept"]) {
      expect(messages.ms.deleteAccountPage[key].length).toBe(
        messages.en.deleteAccountPage[key].length
      );
    }
  });

  it("keeps the same {placeholders} in every translated string", () => {
    const names = (s: string) => (s.match(/\{(\w+)\}/g) ?? []).sort();
    for (const full of leafKeys(messages.en.account.deletion)) {
      const en = get(messages.en.account.deletion, full);
      const ms = get(messages.ms.account.deletion, full);
      if (typeof en === "string") expect(names(ms), full).toEqual(names(en));
    }
  });

  it("the email reasons stay aligned with the on-screen blockers", () => {
    for (const code of USER_FACING_BLOCKERS) {
      expect(BLOCKER_TEXT[code].en).toBe(messages.en.account.deletion.blockers[code]);
      expect(BLOCKER_TEXT[code].ms).toBe(messages.ms.account.deletion.blockers[code]);
    }
  });
});
