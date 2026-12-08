import { formatLongDate } from "@/lib/account-deletion/ui";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/database/prisma";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

/**
 * Shown on every account page while a deletion request is pending (R5.2).
 * Reads the status from the database, not from the session, because the
 * session copy can lag by a few minutes.
 */
export async function AccountDeletionBanner({ locale }: { locale: string }) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return null;

  const user = await prisma.user
    .findUnique({
      where: { id: userId },
      select: { accountStatus: true, deletionScheduledFor: true },
    })
    .catch(() => null);

  if (user?.accountStatus !== "PENDING_DELETION") return null;

  const t = await getTranslations({
    locale,
    namespace: "account.deletion.banner",
  });
  const date = user.deletionScheduledFor
    ? formatLongDate(user.deletionScheduledFor, locale)
    : "";

  return (
    <div
      role="status"
      className="px-4 py-3 border-b border-amber-200 bg-amber-50"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mx-auto text-sm max-w-7xl text-amber-900">
        <span>{t("text", { date })}</span>
        <Link
          href={`/${locale}/account/settings/delete`}
          className="font-medium underline hover:no-underline"
        >
          {t("link")}
        </Link>
      </div>
    </div>
  );
}
