import type { Metadata } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import "./globals.css";
import { ReloadOldResults } from "./return";

const barlow = localFont({
  src: "./fonts/barlow-condensed.woff2",
  weight: "600",
  variable: "--font-barlow-condensed",
});
const host = localFont({
  src: "./fonts/host-grotesk.woff2",
  weight: "400 700",
  variable: "--font-host-grotesk",
});

export const metadata: Metadata = { title: "Local Cardboard" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${barlow.variable} ${host.variable}`}>
      <head>
        <ReloadOldResults />
      </head>
      <body>{children}</body>
    </html>
  );
}
