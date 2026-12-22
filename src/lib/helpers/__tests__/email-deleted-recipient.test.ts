import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  resendSend: vi.fn(),
  smtpSend: vi.fn(),
  logOk: vi.fn(),
  logFail: vi.fn(),
}));

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: m.resendSend };
  },
}));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: m.smtpSend }) },
}));
vi.mock("@/lib/services/email-log-service", () => ({
  logEmailSuccess: m.logOk,
  logEmailFailure: m.logFail,
}));

import { sendMail } from "../email";

const mail = (to: string) => ({ to, subject: "s", html: "<p>x</p>" });

describe("sendMail and anonymized addresses", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESEND_API_KEY = "test-key";
    process.env.RESEND_FROM_EMAIL = "from@example.com";
    m.resendSend.mockResolvedValue({ data: { id: "1" }, error: null });
    m.logOk.mockResolvedValue(undefined);
  });

  it.each([
    "deleted-u1@deleted.invalid",
    "Deleted-U1@Deleted.Invalid",
    "  deleted-u1@deleted.invalid  ",
  ])("refuses %s without touching any transport or the email log", async (to) => {
    await expect(sendMail(mail(to))).rejects.toThrow(/RECIPIENT_DELETED/);
    expect(m.resendSend).not.toHaveBeenCalled();
    expect(m.smtpSend).not.toHaveBeenCalled();
    expect(m.logOk).not.toHaveBeenCalled();
    expect(m.logFail).not.toHaveBeenCalled();
  });

  it("still sends to a normal address", async () => {
    await expect(sendMail(mail("aida@example.com"))).resolves.toMatchObject({
      success: true,
    });
    expect(m.resendSend).toHaveBeenCalledTimes(1);
  });

  it("does not block a lookalike domain", async () => {
    await sendMail(mail("a@notdeleted.invalid.example.com"));
    expect(m.resendSend).toHaveBeenCalledTimes(1);
  });
});
