import type { Metadata } from "next";
import { notFound } from "next/navigation";

// The search bar Ronny kept, on a page for trying it (docs/agents/design.md §
// Designing a component, step 2). A design tool, not part of the site. It
// loads with require() inside the check, as /motion-test does, so production
// builds answer 404 and hold none of it: the harness loads a Google font, and
// a build must not fetch it. Deleted once the search bar is approved.

export const metadata: Metadata = {
  title: "Search bar · Local Cardboard",
  robots: { index: false },
};

export default async function SearchBarPrototypePage({
  searchParams,
}: {
  searchParams: Promise<{ v?: string }>;
}) {
  // ?v=2 opens the second "starts to type" version (the picker keeps it in the address).
  const { v } = await searchParams;
  if (process.env.NODE_ENV === "development") {
    /* eslint-disable @typescript-eslint/no-require-imports -- loaded only in development, see above */
    const { Harness } = require("./Harness") as typeof import("./Harness");
    /* eslint-enable @typescript-eslint/no-require-imports */
    return <Harness initialVariant={(parseInt(v ?? "1", 10) || 1) - 1} />;
  }
  notFound();
}
