import { createMetadata } from "@/lib/seo";
import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";

/**
 * Public account-deletion page.
 *
 * Google Play requires a web page where a user can ask for deletion without
 * the app installed. It must be reachable signed out, name the app, make the
 * path obvious, and say what is deleted and what is kept. Keep the wording in
 * sync with the Privacy Policy section "Account and Data Deletion".
 */
type RouteParams = Promise<{ locale: string }>;

export async function generateStaticParams() {
  return [{ locale: "en" }, { locale: "ms" }];
}

export async function generateMetadata({
  params,
}: {
  params: RouteParams;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "deleteAccountPage" });
  return createMetadata({
    title: t("metaTitle"),
    description: t("metaDescription"),
    keywords: ["delete account", "Fishon", "data deletion", "privacy"],
    canonicalUrl: `https://www.fishon.my/${locale}/delete-account`,
  });
}

export default async function DeleteAccountPublicPage({
  params,
}: {
  params: RouteParams;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: "deleteAccountPage" });

  const captainBase = (
    process.env.NEXT_PUBLIC_CAPTAIN_URL || "https://captain.fishon.my"
  ).replace(/\/$/, "");
  const signInHref = `/${locale}/login?next=/${locale}/account/settings/delete`;

  const list = (key: string): string[] => {
    const raw = t.raw(key);
    return Array.isArray(raw) ? (raw as string[]) : [];
  };

  return (
    <div className="relative isolate">
      <section className="text-white bg-linear-to-br from-slate-900 via-slate-800 to-slate-900">
        <div className="px-4 py-20 mx-auto max-w-7xl sm:py-24">
          <h1 className="mb-4 text-3xl font-bold tracking-tight sm:text-4xl">
            {t("heading")}
          </h1>
          <p className="max-w-2xl text-sm leading-relaxed text-slate-300 sm:text-base">
            {t("intro")}
          </p>
          <p className="mt-2 text-xs text-slate-400">{t("owner")}</p>
        </div>
      </section>

      <div className="px-4 py-12 mx-auto space-y-10 prose max-w-3xl prose-slate prose-headings:scroll-mt-24">
        <section id="who">
          <h2>{t("whoHeading")}</h2>
          <p>{t("whoBody")}</p>
        </section>

        <section id="how">
          <h2>{t("stepsHeading")}</h2>
          <ol>
            {list("steps").map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <p className="not-prose">
            <Link
              href={signInHref}
              className="inline-block px-5 py-2.5 text-sm font-medium text-white bg-red-600 rounded-md hover:bg-red-700"
            >
              {t("signInCta")}
            </Link>
          </p>
        </section>

        <section id="what-happens">
          <h2>{t("timelineHeading")}</h2>
          <ul>
            {list("timeline").map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>

        <section id="data-deleted">
          <h2>{t("deletedHeading")}</h2>
          <ul>
            {list("deleted").map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>

        <section id="data-kept">
          <h2>{t("keptHeading")}</h2>
          <ul>
            {list("kept").map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          <p>
            <Link href={`/${locale}/privacy#data-deletion`}>
              {t("privacyLink")}
            </Link>
          </p>
        </section>

        <section id="captains">
          <h2>{t("captainHeading")}</h2>
          <p>{t("captainBody")}</p>
          <p className="not-prose">
            <a
              href={`${captainBase}/delete-account`}
              className="inline-block px-5 py-2.5 text-sm font-medium border rounded-md border-slate-300 text-slate-900 hover:bg-slate-50"
            >
              {t("captainCta")}
            </a>
          </p>
        </section>

        <section id="help">
          <h2>{t("supportHeading")}</h2>
          <p>
            {t("supportBody")}{" "}
            <a href="mailto:support@fishon.my">support@fishon.my</a>
          </p>
        </section>
      </div>
    </div>
  );
}
