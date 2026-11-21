import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Commissioner, Texturina } from "next/font/google";
import { cn } from "@/lib/utils";
import "./globals.css";

// The one thing kept from the first fresh start (DESIGN.md, "Typography"): Commissioner
// for text, Texturina for card names and headings, with its optical-size axis.
const commissioner = Commissioner({ subsets: ["latin"], variable: "--font-sans" });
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
