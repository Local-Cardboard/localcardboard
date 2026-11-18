"use client";

// The inspector's bar and Agentation, rendered by the root layout in
// development only. They live in the app's own React tree, as they did in the
// original test page: a React root of their own, started while Next was still
// hydrating the page, left the page dead most of the time (README.md, Wiring).

import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";

// Never rendered on the server, and only downloaded on a page that shows it.
const Inspector = dynamic(() => import("./inspector"), { ssr: false });

const never = () => () => {};

/**
 * Nothing on the server or while hydrating, and nothing on a page whose clock
 * src/instrumentation-client.ts left alone; the bar on a page it patched.
 */
// @public: src/app/layout.tsx loads it with require(), which Knip can't follow.
export function MotionInspectorBar() {
  const installed = useSyncExternalStore(
    never,
    () => "__motionInspector" in window,
    () => false,
  );
  return installed ? <Inspector /> : null;
}
