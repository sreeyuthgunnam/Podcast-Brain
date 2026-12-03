import type { Metadata } from "next";
import localFont from "next/font/local";
import { ThemeProvider } from "@/components/theme-provider";
import { getSiteUrl } from "@/lib/site-url";
import "./globals.css";

const geistSans = localFont({
  src: "./fonts/GeistVF.woff",
  variable: "--font-geist-sans",
  weight: "100 900",
});
const geistMono = localFont({
  src: "./fonts/GeistMonoVF.woff",
  variable: "--font-geist-mono",
  weight: "100 900",
});

export const metadata: Metadata = {
  title: {
    default: "Podcast Brain - AI-Powered Podcast Search",
    template: "%s | Podcast Brain",
  },
  description:
    "Search, summarize, and chat with hundreds of hours of podcast content instantly using AI.",
  keywords: [
    "podcast",
    "AI",
    "search",
    "transcription",
    "summary",
    "chat",
    "audio",
    "machine learning",
  ],
  authors: [{ name: "Podcast Brain" }],
  creator: "Podcast Brain",
  metadataBase: new URL(getSiteUrl()),
  openGraph: {
    type: "website",
    locale: "en_US",
    url: "/",
    title: "Podcast Brain - AI-Powered Podcast Search",
    description:
      "Search, summarize, and chat with hundreds of hours of podcast content instantly using AI.",
    siteName: "Podcast Brain",
  },
  twitter: {
    card: "summary",
    title: "Podcast Brain - AI-Powered Podcast Search",
    description:
      "Search, summarize, and chat with hundreds of hours of podcast content instantly using AI.",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
  icons: {
    icon: "/favicon.ico",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased min-h-screen`}
      >
        <ThemeProvider>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
