import type { Metadata } from "next";
import type { ReactNode } from "react";
import { earlyScript } from "@/dev/motion-inspector/early";
import "./globals.css";

export const metadata: Metadata = {
  title: "Local Cardboard",
  description: "Find which local game shops have the Magic card you want.",
};

// Record page-load takes (⇧L) before the app runs (src/dev/motion-inspector/README.md).
const motionInspectorEarly =
  process.env.NODE_ENV === "development" ? `(${earlyScript.toString()})()` : null;

// Keeping require() inside this check keeps the inspector bar and Agentation out of production builds.
const MotionInspectorBar =
  process.env.NODE_ENV === "development"
    ? /* eslint-disable-next-line @typescript-eslint/no-require-imports -- see above */
      (require("@/dev/motion-inspector/boot") as typeof import("@/dev/motion-inspector/boot"))
        .MotionInspectorBar
    : null;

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
      <body>
        {children}
        {MotionInspectorBar && <MotionInspectorBar />}
      </body>
    </html>
  );
}
