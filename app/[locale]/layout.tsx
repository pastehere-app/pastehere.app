import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Geist, JetBrains_Mono } from "next/font/google";
import { hasLocale, NextIntlClientProvider } from "next-intl";
import { getMessages, getTranslations, setRequestLocale } from "next-intl/server";
import "../globals.css";
import { ThemeProvider } from "@/lib/theme-provider";
import { ToastProvider } from "@/lib/toast-context";
import { sourceUrl } from "@/lib/instance";
import { MAX_FILE_BYTES } from "@/lib/limits";
import { InstanceProvider } from "@/lib/instance-context";
import { LayoutClient } from "@/components/layout-client";
import { InstanceExtras } from "@/instance/extras";
import { TopbarExtra } from "@/instance/topbar";
import { indexable } from "@/instance/indexing";
import { routing, type Locale } from "@/i18n/routing";
import {
  SITE_URL,
  SITE_NAME,
  localeOgTag,
  ogLocaleAlternates,
  languageAlternates,
  localePath,
} from "@/lib/seo";

// Self-hosted via next/font — served same-origin, so the strict CSP
// (style-src/font-src 'self') covers them with no external Google origins.
const geist = Geist({
  subsets: ["latin"],
  variable: "--font-geist",
  display: "swap",
});
const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains",
  display: "swap",
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffffff",
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "meta" });
  const url = `${SITE_URL}${localePath(locale as Locale, "/")}`;

  return {
    title: t("homeTitle"),
    description: t("description"),
    metadataBase: new URL(SITE_URL),
    // Keeps the instance out of search results (see instance/indexing.ts).
    // Inherited by every page that doesn't set its own `robots`.
    ...(indexable ? {} : { robots: { index: false, follow: false } }),
    alternates: {
      canonical: url,
      languages: languageAlternates("/"),
    },
    openGraph: {
      title: t("homeTitle"),
      description: t("description"),
      url,
      siteName: SITE_NAME,
      type: "website",
      images: [`${SITE_URL}/opengraph-image`],
      locale: localeOgTag(locale as Locale),
      alternateLocale: ogLocaleAlternates(locale as Locale),
    },
    twitter: {
      card: "summary_large_image",
      title: t("homeTitle"),
      description: t("description"),
    },
    icons: {
      icon: "/icon.svg",
      apple: "/apple-touch-icon.png",
    },
    appleWebApp: {
      capable: true,
      title: SITE_NAME,
      statusBarStyle: "default",
    },
  };
}

export default async function LocaleLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();

  // Opt this layout (and its pages, where they also call it) into static
  // rendering for the known locales.
  setRequestLocale(locale);

  // Reading the proxy-set nonce here forces per-request (dynamic) rendering for
  // the whole route tree. That's what makes Next.js stamp its `nonce` onto every
  // bundled/inline script it emits — without it, statically-rendered HTML ships
  // un-nonced scripts that the production `strict-dynamic` CSP rejects.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const messages = await getMessages();

  return (
    <html
      lang={locale}
      className={`${geist.variable} ${jetbrainsMono.variable}`}
    >
      {/* suppressHydrationWarning: browser extensions (e.g. Grammarly) inject
          attributes like data-gr-ext-installed onto <body> before React
          hydrates, which would otherwise log a benign mismatch warning. */}
      <body suppressHydrationWarning>
        <InstanceExtras locale={locale} nonce={nonce} />
        <ThemeProvider>
          <ToastProvider>
            <InstanceProvider value={{ sourceUrl, maxFileBytes: MAX_FILE_BYTES }}>
              <NextIntlClientProvider messages={messages}>
                <LayoutClient topbarExtra={<TopbarExtra locale={locale} />} />
                {children}
              </NextIntlClientProvider>
            </InstanceProvider>
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
