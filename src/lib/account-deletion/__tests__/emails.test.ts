import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock("@/lib/helpers/email", () => ({ sendMail }));

import {
  BLOCKER_TEXT,
  SUPPORT_EMAIL,
  sendDeletionCancelledEmail,
  sendDeletionCodeEmail,
  sendDeletionCompletedEmail,
  sendDeletionPostponedEmail,
  sendDeletionRequestedEmail,
} from "../emails";

const lastMail = () => sendMail.mock.calls.at(-1)![0] as {
  to: string;
  subject: string;
  html: string;
  emailType: string;
  userId?: string;
};

describe("account deletion emails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendMail.mockResolvedValue({ success: true });
  });

  it("all are logged with the ACCOUNT_DELETION type", async () => {
    await sendDeletionCodeEmail({ to: "a@x.com", code: "123456", expiryMinutes: 10 });
    await sendDeletionRequestedEmail({ to: "a@x.com", scheduledFor: new Date() });
    await sendDeletionPostponedEmail({ to: "a@x.com", codes: ["ACTIVE_BOOKINGS"] });
    await sendDeletionCancelledEmail({ to: "a@x.com" });
    await sendDeletionCompletedEmail({ to: "a@x.com" });
    expect(sendMail).toHaveBeenCalledTimes(5);
    for (const c of sendMail.mock.calls) {
      expect(c[0].emailType).toBe("ACCOUNT_DELETION");
    }
  });

  describe("code email", () => {
    it("contains the code and the expiry, and tells the user nothing is deleted yet", async () => {
      await sendDeletionCodeEmail({ to: "a@x.com", userName: "Aida", code: "654321", expiryMinutes: 10 });
      const m = lastMail();
      expect(m.html).toContain("654321");
      expect(m.html).toContain("10 minutes");
      expect(m.html).toMatch(/Nothing is deleted yet/);
      expect(m.html).toContain("Hai Aida");
    });
  });

  describe("request received", () => {
    it("states the date, the cancel link and the support address, and carries no code", async () => {
      await sendDeletionRequestedEmail({
        to: "a@x.com",
        userName: "Aida",
        scheduledFor: new Date("2027-01-07T00:00:00.000Z"),
        userId: "u1",
      });
      const m = lastMail();
      expect(m.html).toContain("7 January 2027");
      expect(m.html).toContain("/en/account/settings/delete");
      expect(m.html).toContain("/ms/account/settings/delete");
      expect(m.html).toContain(SUPPORT_EMAIL);
      expect(m.html).not.toMatch(/\b\d{6}\b/);
      expect(m.userId).toBe("u1");
    });

    it("explains a possible delay only when something is open", async () => {
      await sendDeletionRequestedEmail({ to: "a@x.com", scheduledFor: new Date() });
      expect(lastMail().html).not.toContain("may be later");
      await sendDeletionRequestedEmail({
        to: "a@x.com",
        scheduledFor: new Date(),
        outstandingCodes: ["ACTIVE_BOOKINGS"],
      });
      expect(lastMail().html).toContain("may be later");
      expect(lastMail().html).toContain(BLOCKER_TEXT.ACTIVE_BOOKINGS.en);
    });
  });

  describe("postponed", () => {
    it("lists each known reason in English and Malay, and skips internal codes", async () => {
      await sendDeletionPostponedEmail({
        to: "a@x.com",
        codes: ["REFUND_IN_PROGRESS", "POST_TRIP_HOLD", "POLICY_NOT_APPROVED"],
      });
      const { html } = lastMail();
      expect(html).toContain(BLOCKER_TEXT.REFUND_IN_PROGRESS.en);
      expect(html).toContain(BLOCKER_TEXT.POST_TRIP_HOLD.ms);
      expect(html).not.toContain("POLICY_NOT_APPROVED");
    });
  });

  describe("completed: chat notice", () => {
    it("says how long chat is kept, in both languages", async () => {
      await sendDeletionCompletedEmail({ to: "a@x.com", chatRemovedInDays: 30 });
      const { html } = lastMail();
      expect(html).toContain("kept for 30 days");
      expect(html).toContain("disimpan selama 30 hari");
    });

    it("says nothing about chat when none is kept", async () => {
      await sendDeletionCompletedEmail({ to: "a@x.com", chatRemovedInDays: null });
      expect(lastMail().html).not.toContain("chat messages");
      await sendDeletionCompletedEmail({ to: "a@x.com" });
      expect(lastMail().html).not.toContain("chat messages");
    });
  });

  describe("completed", () => {
    it("goes to the original address with no user id, and never promises full erasure", async () => {
      await sendDeletionCompletedEmail({ to: "aida@example.com", userName: "Aida" });
      const m = lastMail();
      expect(m.to).toBe("aida@example.com");
      expect(m.userId).toBeUndefined();
      expect(m.html).toMatch(/keep booking, payment and refund records/);
    });
  });

  it("escapes HTML in the user's name in every template", async () => {
    const evil = `<script>alert(1)</script>`;
    await sendDeletionCodeEmail({ to: "a@x.com", userName: evil, code: "123456", expiryMinutes: 10 });
    await sendDeletionRequestedEmail({ to: "a@x.com", userName: evil, scheduledFor: new Date() });
    await sendDeletionPostponedEmail({ to: "a@x.com", userName: evil, codes: [] });
    await sendDeletionCancelledEmail({ to: "a@x.com", userName: evil });
    await sendDeletionCompletedEmail({ to: "a@x.com", userName: evil });
    for (const c of sendMail.mock.calls) {
      expect(c[0].html).not.toContain("<script>");
      expect(c[0].html).toContain("&lt;script&gt;");
    }
  });

  it("falls back to 'there' when there is no name", async () => {
    await sendDeletionCancelledEmail({ to: "a@x.com", userName: "  " });
    expect(lastMail().html).toContain("Hi there");
  });
});
