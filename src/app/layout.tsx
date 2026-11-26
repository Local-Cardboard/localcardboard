import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Texturina } from "next/font/google";
import localFont from "next/font/local";
import { cn } from "@/lib/utils";
import "./globals.css";

const commissioner = localFont({
  src: "./fonts/commissioner-1.012-latin-ext.woff2",
  weight: "400 700",
  style: "normal",
  display: "swap",
  adjustFontFallback: "Arial",
  variable: "--font-sans",
});
const texturina = Texturina({ subsets: ["latin"], axes: ["opsz"], variable: "--font-heading" });

export const metadata: Metadata = {
  title: "Local Cardboard",
  description: "Find which local game shops have the Magic card you want.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={cn("font-sans", commissioner.variable, texturina.variable)}>
      <body>{children}</body>
    </html>
  );
}
