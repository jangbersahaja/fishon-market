import { sendMail } from "@/lib/helpers/email";

/**
 * Account-deletion emails. Local templates (design section 10) so this feature
 * needs no change to the external @fishon/email package. Task 8.1 adds the
 * request, postponed, cancelled and completed notices next to this one.
 *
 * Never log or persist the code: it only travels inside the email body.
 */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface SendDeletionCodeParams {
  to: string;
  userName?: string | null;
  code: string;
  expiryMinutes: number;
  userId?: string;
}

export async function sendDeletionCodeEmail(p: SendDeletionCodeParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const code = escapeHtml(p.code);
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.5">
  <p>Hi ${name},</p>
  <p>You asked to delete your Fishon account. Enter this code to confirm:</p>
  <p style="font-size:32px;font-weight:bold;letter-spacing:8px;background:#f5f5f5;padding:16px 24px;display:inline-block;border-radius:8px">${code}</p>
  <p>The code expires in ${p.expiryMinutes} minutes. Nothing is deleted yet: your account stays active for a 30-day grace period and you can cancel any time before then.</p>
  <p>If you did not ask for this, ignore this email and consider changing your password.</p>
  <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">
  <p>Hai ${name}, anda meminta untuk memadam akaun Fishon anda. Masukkan kod di atas untuk mengesahkan. Kod tamat tempoh dalam ${p.expiryMinutes} minit. Tiada apa dipadam lagi; akaun anda kekal aktif selama 30 hari dan anda boleh membatalkannya pada bila-bila masa. Jika bukan anda yang meminta, abaikan e-mel ini.</p>
  </body></html>`;

  return sendMail({
    to: p.to,
    subject: "Confirm your Fishon account deletion",
    html,
    emailType: "ACCOUNT_DELETION",
    userId: p.userId,
  });
}

// ---------------------------------------------------------------------------
// Request received, postponed, cancelled and completed notices (task 8.1).
// None of these carries a code or a token.
// ---------------------------------------------------------------------------

export const SUPPORT_EMAIL = "support@fishon.my";

function appUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || "https://fishon.my").replace(
    /\/$/,
    ""
  );
}

function formatDate(d: Date): string {
  return d.toLocaleDateString("en-MY", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kuala_Lumpur",
  });
}

/** Plain-language reason for each blocker code (never shown for policy codes). */
export const BLOCKER_TEXT: Record<string, { en: string; ms: string }> = {
  ACTIVE_BOOKINGS: {
    en: "You still have a booking that isn't finished yet.",
    ms: "Anda masih mempunyai tempahan yang belum selesai.",
  },
  REFUND_IN_PROGRESS: {
    en: "A refund is still being processed.",
    ms: "Bayaran balik masih diproses.",
  },
  PAYMENT_SESSION_OPEN: {
    en: "A payment is still in progress.",
    ms: "Satu pembayaran masih dalam proses.",
  },
  POST_TRIP_HOLD: {
    en: "A recent trip is still within our dispute window.",
    ms: "Satu trip baru-baru ini masih dalam tempoh pertikaian kami.",
  },
};

function reasonsList(codes: string[], lang: "en" | "ms"): string {
  const items = codes
    .map((c) => BLOCKER_TEXT[c]?.[lang])
    .filter((t): t is string => !!t)
    .map((t) => `<li>${escapeHtml(t)}</li>`);
  return items.length ? `<ul>${items.join("")}</ul>` : "";
}

function layout(innerHtml: string): string {
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.5">${innerHtml}</body></html>`;
}

const settingsLink = (lang: "en" | "ms") =>
  `${appUrl()}/${lang}/account/settings/delete`;

export interface RequestedEmailParams {
  to: string;
  userName?: string | null;
  scheduledFor: Date;
  /** Blocker codes found at request time (may be empty). */
  outstandingCodes?: string[];
  userId?: string;
}

/** Sent when the request is accepted (R1.8). */
export async function sendDeletionRequestedEmail(p: RequestedEmailParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const date = escapeHtml(formatDate(p.scheduledFor));
  const codes = p.outstandingCodes ?? [];
  const waits = codes.length > 0;
  const html = layout(`
  <p>Hi ${name},</p>
  <p>We received your request to delete your Fishon account. Your account will be deleted on or after <strong>${date}</strong>.</p>
  ${
    waits
      ? `<p>Deletion only happens once nothing is left open, so it may be later than that date:</p>${reasonsList(codes, "en")}`
      : ""
  }
  <p>Until then you can still sign in, and you can cancel any time: <a href="${settingsLink("en")}">cancel the request</a>. You won't be able to make new bookings while it's pending; your existing bookings are not affected.</p>
  <p>We keep booking and payment records where we are required to, without your personal details.</p>
  <p>Didn't ask for this? Cancel it using the link above and contact ${SUPPORT_EMAIL}.</p>
  <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">
  <p>Hai ${name}, kami telah menerima permintaan anda untuk memadam akaun Fishon. Akaun anda akan dipadam pada atau selepas <strong>${date}</strong>.${waits ? " Pemadaman hanya berlaku apabila tiada urusan yang tertunggak, jadi ia mungkin lebih lewat." : ""} Anda masih boleh log masuk dan membatalkannya pada bila-bila masa: <a href="${settingsLink("ms")}">batalkan permintaan</a>. Tempahan baharu tidak boleh dibuat semasa permintaan ini belum selesai; tempahan sedia ada tidak terjejas. Hubungi ${SUPPORT_EMAIL} jika bukan anda yang meminta.</p>`);
  return sendMail({
    to: p.to,
    subject: "We received your account deletion request",
    html,
    emailType: "ACCOUNT_DELETION",
    userId: p.userId,
  });
}

export interface PostponedEmailParams {
  to: string;
  userName?: string | null;
  codes: string[];
  userId?: string;
}

/** Sent once when the grace period is over but something is still open (R6.2). */
export async function sendDeletionPostponedEmail(p: PostponedEmailParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const html = layout(`
  <p>Hi ${name},</p>
  <p>Your 30-day wait for deleting your Fishon account is over, but we can't delete it yet:</p>
  ${reasonsList(p.codes, "en")}
  <p>We'll delete your account automatically once these are settled. You don't need to do anything, and you can still <a href="${settingsLink("en")}">cancel the request</a>.</p>
  <p>Questions? ${SUPPORT_EMAIL}</p>
  <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">
  <p>Hai ${name}, tempoh menunggu 30 hari telah tamat tetapi akaun anda belum boleh dipadam:</p>
  ${reasonsList(p.codes, "ms")}
  <p>Kami akan memadam akaun anda secara automatik selepas semua ini selesai. Anda masih boleh <a href="${settingsLink("ms")}">membatalkan permintaan</a>.</p>`);
  return sendMail({
    to: p.to,
    subject: "Your Fishon account deletion is on hold",
    html,
    emailType: "ACCOUNT_DELETION",
    userId: p.userId,
  });
}

export interface CancelledEmailParams {
  to: string;
  userName?: string | null;
  userId?: string;
}

export async function sendDeletionCancelledEmail(p: CancelledEmailParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const html = layout(`
  <p>Hi ${name},</p>
  <p>Your request to delete your Fishon account has been cancelled. Your account is active again and you can book as usual.</p>
  <p>If you didn't do this, please change your password and contact ${SUPPORT_EMAIL}.</p>
  <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">
  <p>Hai ${name}, permintaan anda untuk memadam akaun Fishon telah dibatalkan. Akaun anda aktif semula.</p>`);
  return sendMail({
    to: p.to,
    subject: "Your account deletion request was cancelled",
    html,
    emailType: "ACCOUNT_DELETION",
    userId: p.userId,
  });
}

export interface CompletedEmailParams {
  to: string;
  userName?: string | null;
  /** Days until the chat is removed, or null/undefined when it is not kept. */
  chatRemovedInDays?: number | null;
}

/**
 * Sent after the purge, to the ORIGINAL address held in memory only. The
 * address is gone from our database by then, so no userId is attached.
 */
export async function sendDeletionCompletedEmail(p: CompletedEmailParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const html = layout(`
  <p>Hi ${name},</p>
  <p>Your Fishon account has been deleted and your personal details have been removed.</p>
  <p>We keep booking, payment and refund records where we are required to, without your name, email or phone number.</p>
  ${
    p.chatRemovedInDays != null
      ? `<p>Your chat messages with captains are kept for ${p.chatRemovedInDays} days so we can help with any dispute, then removed.</p>`
      : ""
  }
  <p>This is the last email you'll get from us about your account. Questions? ${SUPPORT_EMAIL}</p>
  <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">
  <p>Hai ${name}, akaun Fishon anda telah dipadam dan butiran peribadi anda telah dibuang. Kami menyimpan rekod tempahan, pembayaran dan bayaran balik yang diwajibkan, tanpa nama, e-mel atau nombor telefon anda.${
    p.chatRemovedInDays != null
      ? ` Mesej sembang anda dengan kapten disimpan selama ${p.chatRemovedInDays} hari supaya kami boleh membantu jika ada pertikaian, kemudian dibuang.`
      : ""
  }</p>`);
  return sendMail({
    to: p.to,
    subject: "Your Fishon account has been deleted",
    html,
    emailType: "ACCOUNT_DELETION",
  });
}
