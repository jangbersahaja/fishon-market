import { DeleteAccountFlow } from "@/components/account/DeleteAccountFlow";
import { auth } from "@/lib/auth/auth";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { redirect } from "next/navigation";

export const metadata = {
  title: "Delete account - Fishon.my",
  description: "Request deletion of your Fishon account",
  robots: { index: false, follow: false },
};

type RouteParams = Promise<{ locale: string }>;

export default async function DeleteAccountPage({
  params,
}: {
  params: RouteParams;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user?.id) {
    redirect(`/${locale}/login?next=/${locale}/account/settings/delete`);
  }

  const t = await getTranslations("account.deletion");

  return (
    <div className="max-w-3xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">{t("title")}</h1>
        <p className="mt-1 text-sm text-gray-500">{t("description")}</p>
      </div>
      <DeleteAccountFlow />
    </div>
  );
}
