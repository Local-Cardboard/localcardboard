import type { Metadata } from "next";
import { notFound } from "next/navigation";

// "Search cards" in the empty search bar, four versions of how the words
// leave and come back, behind Emil's picker (docs/agents/design.md § Designing a
// component, step 2; #235). A design tool, not part of the site. It loads
// with require() inside the check, as /motion-test does, so production builds
// answer 404 and hold none of it.
// Deleted once Ronny keeps a version.

export const metadata: Metadata = {
  title: "Search words · Local Cardboard",
  robots: { index: false },
};

export default function SearchWordsPrototypePage() {
  if (process.env.NODE_ENV === "development") {
    /* eslint-disable @typescript-eslint/no-require-imports -- loaded only in development, see above */
    const { Harness } = require("./Harness") as typeof import("./Harness");
    /* eslint-enable @typescript-eslint/no-require-imports */
    return <Harness />;
  }
  notFound();
}
