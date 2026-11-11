import type { Metadata } from "next";
import { notFound } from "next/navigation";

// The motion inspector's test page (src/dev/motion-inspector/README.md): eight
// kinds of motion for `npm run motion:check` to drive. A development tool, not
// part of the site. It loads with require() inside the check, so production
// builds answer 404 and hold none of the page or the Motion library.

export const metadata: Metadata = {
  // The check picks this tab for video takes by its title.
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
