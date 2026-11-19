import type { Metadata } from "next";
import { notFound } from "next/navigation";

// Requiring the test page inside the development check keeps Motion out of production builds.
// See src/dev/motion-inspector/README.md.

export const metadata: Metadata = {
  title: "Motion test page",
  robots: { index: false },
};

export default function MotionTestRoute() {
  if (process.env.NODE_ENV === "development") {
    /* eslint-disable @typescript-eslint/no-require-imports -- loaded only in development, see above */
    const { MotionTestPage } =
      require("@/dev/motion-inspector/test-page/MotionTestPage") as typeof import("@/dev/motion-inspector/test-page/MotionTestPage");
    /* eslint-enable @typescript-eslint/no-require-imports */
    return <MotionTestPage />;
  }
  notFound();
}
