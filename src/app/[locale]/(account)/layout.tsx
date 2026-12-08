import { AccountDeletionBanner } from "@/components/account/AccountDeletionBanner";
import { AccountNav } from "@/components/account/AccountNav";

export default async function AccountLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  return (
    <div className="min-h-screen bg-gray-50">
      <AccountNav />
      <AccountDeletionBanner locale={locale} />
      {/* Main Content */}
      <main className="px-4 py-6 mx-auto max-w-7xl sm:px-6 lg:px-8">
        {children}
      </main>
    </div>
  );
}
