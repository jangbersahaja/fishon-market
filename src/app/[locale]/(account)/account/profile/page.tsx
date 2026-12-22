import { ProfileForm } from "@/components/account";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/database/prisma";
import { getLocale, getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";

export const metadata = {
  title: "Profile Settings - Fishon.my",
  description: "Manage your profile information",
};

type RouteParams = Promise<{ locale: string }>;

export default async function ProfilePage({ params }: { params: RouteParams }) {
  const { locale: paramLocale } = await params;
  setRequestLocale(paramLocale);

  const session = await auth();
  const t = await getTranslations("account.profile");
  const td = await getTranslations("account.deletion");

  if (!session?.user?.id) {
    const locale = await getLocale();
    redirect(`/${locale}/login?next=/${locale}/account/profile`);
  }

  // Fetch complete user profile
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      name: true,
      email: true,
      phone: true,
      image: true,
      streetAddress: true,
      city: true,
      state: true,
      postcode: true,
      country: true,
      emergencyName: true,
      emergencyPhone: true,
      emergencyRelation: true,
    },
  });

  if (!user) {
    const locale = await getLocale();
    redirect(`/${locale}/login?next=/${locale}/account/profile`);
  }

  return (
    <div className="max-w-7xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">{t("title")}</h1>
        <p className="mt-1 text-sm text-gray-500">{t("description")}</p>
      </div>

      <ProfileForm user={user} />

      <section
        aria-labelledby="delete-account-heading"
        className="pt-6 mt-10 border-t border-gray-200"
      >
        <h2
          id="delete-account-heading"
          className="text-lg font-semibold text-gray-900"
        >
          {td("title")}
        </h2>
        <p className="mt-1 text-sm text-gray-500">
          {td("profileLinkDescription")}
        </p>
        <Link
          href={`/${paramLocale}/account/settings/delete`}
          className="inline-block mt-3 text-sm font-medium text-red-600 underline hover:text-red-700"
        >
          {td("profileLinkCta")}
        </Link>
      </section>
    </div>
  );
}
