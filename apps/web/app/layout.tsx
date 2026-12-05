import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

const vietnam = localFont({
  src: [
    { path: "./fonts/BeVietnamPro-Regular.ttf", weight: "400", style: "normal" },
    { path: "./fonts/BeVietnamPro-Medium.ttf", weight: "500", style: "normal" },
    { path: "./fonts/BeVietnamPro-SemiBold.ttf", weight: "600", style: "normal" },
    { path: "./fonts/BeVietnamPro-Bold.ttf", weight: "700", style: "normal" },
  ],
  variable: "--font-vietnam",
  display: "swap",
});

const geistMono = localFont({
  src: "./fonts/GeistMono-VF.ttf",
  weight: "100 900",
  variable: "--font-geist-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "Flume. Two channels. One pool.", template: "%s · Flume" },
  description:
    "Flume routes orders on PREDICT prediction markets through two channels into one pool. Verified humans trade at a 0% effective entry fee. Everyone else pays the full fee plus a skew surcharge, and that money goes to liquidity providers.",
  applicationName: "Flume",
};

export const viewport: Viewport = {
  themeColor: "#fff0d8",
  colorScheme: "light",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${vietnam.variable} ${geistMono.variable}`}>
      <body className="min-h-dvh bg-canvas">{children}</body>
    </html>
  );
}
