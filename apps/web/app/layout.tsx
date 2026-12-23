import type { Metadata } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import "./globals.css";

const anton = localFont({ src: "./fonts/anton.woff2", weight: "400", variable: "--font-anton" });
const goudy = localFont({
  src: "./fonts/goudy-bookletter-1911.woff2",
  weight: "400",
  variable: "--font-goudy-bookletter-1911",
  adjustFontFallback: "Times New Roman",
});
const host = localFont({
  src: "./fonts/host-grotesk.woff2",
  weight: "400 700",
  variable: "--font-host-grotesk",
});

export const metadata: Metadata = { title: "Local Cardboard" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${anton.variable} ${goudy.variable} ${host.variable}`}>
      <body>{children}</body>
    </html>
  );
}
