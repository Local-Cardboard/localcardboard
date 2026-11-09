import type { Metadata } from "next";
import type { ReactNode } from "react";
import { earlyScript } from "@/dev/motion-inspector/early";
import "./globals.css";

export const metadata: Metadata = {
  title: "Local Cardboard",
  description: "Find which local game shops have the Magic card you want.",
};

// Development only: the motion inspector's page-load takes (⇧L) record from the
// top of <head>, before the app's code runs (src/dev/motion-inspector/README.md).
// It does nothing unless a take was asked for.
const motionInspectorEarly =
  process.env.NODE_ENV === "development" ? `(${earlyScript.toString()})()` : null;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      {motionInspectorEarly && (
        <head>
          <script
            data-motion-inspector-early=""
            dangerouslySetInnerHTML={{ __html: motionInspectorEarly }}
          />
        </head>
      )}
      <body>{children}</body>
    </html>
  );
}
