import "@mantine/core/styles.css";
import "./globals.css";

import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Script from "next/script";
import { ColorSchemeScript, MantineProvider, mantineHtmlProps } from "@mantine/core";
import { theme } from "@/theme";
import { TopNav } from "@/components/TopNav";

/**
 * Cloudflare Web Analytics site token (site "jareddev.com"). Public by
 * design: it ships in every page's HTML. Cookieless page views plus
 * real-user Core Web Vitals, replacing Vercel Analytics + Speed Insights.
 */
const CF_WEB_ANALYTICS_TOKEN = "577b83d5cb8f4f8f9400d686225c5735";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://jareddev.com"),
  title: {
    default: "Jared Malcolm · Frontend Engineering",
    template: "%s · Jared Malcolm",
  },
  description:
    "14 years in software, frontend-focused with full-stack background. AI tooling is the daily driver, not a learning curve. Open to engineering leadership or senior IC.",
  openGraph: {
    type: "profile",
    siteName: "jareddev.com",
    url: "https://jareddev.com",
    title: "Jared Malcolm · Frontend Engineering",
    description:
      "Paste a job description and get an honest read on whether Jared fits. Leadership or senior IC, the eval is grounded in his actual profile.",
  },
  twitter: {
    card: "summary_large_image",
    title: "Jared Malcolm · Frontend Engineering",
    description:
      "Paste a job description and get an honest read on whether Jared fits.",
  },
  alternates: {
    canonical: "https://jareddev.com",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" {...mantineHtmlProps} className={`${geistSans.variable} ${geistMono.variable}`}>
      <head>
        {/* Open the TLS connection to Cloudflare Turnstile up front so
         * that when the widget actually mounts (deferred until the user
         * focuses the Fit Tool textarea), the request fires without
         * paying the ~300ms handshake. Preconnect transfers no bytes;
         * it's cheap for users who never engage. */}
        <link rel="preconnect" href="https://challenges.cloudflare.com" />
        <ColorSchemeScript forceColorScheme="dark" />
      </head>
      <body>
        <MantineProvider theme={theme} forceColorScheme="dark">
          <TopNav />
          {children}
        </MantineProvider>
        {/* Cloudflare Web Analytics beacon. Production builds only, so
         * `pnpm dev` traffic never lands in the dashboard. */}
        {process.env.NODE_ENV === "production" && (
          <Script
            src="https://static.cloudflareinsights.com/beacon.min.js"
            data-cf-beacon={JSON.stringify({ token: CF_WEB_ANALYTICS_TOKEN })}
            strategy="afterInteractive"
          />
        )}
      </body>
    </html>
  );
}
