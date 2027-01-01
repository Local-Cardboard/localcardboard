import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { ReloadOldResults } from "./return";

export const metadata: Metadata = { title: "Local Cardboard" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <ReloadOldResults />
      </head>
      <body>{children}</body>
    </html>
  );
}
