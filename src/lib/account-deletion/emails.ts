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
