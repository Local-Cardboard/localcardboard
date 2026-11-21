// Throwaway prototype: card search. Below 1024px the locked mobile Feature screen; from 1024px the
// desktop command palette. Nothing outside this folder imports from it.

import type { Metadata, Viewport } from "next";
import { Harness } from "./harness";

export const metadata: Metadata = {
  title: "Card search prototype · Local Cardboard",
};

// Mobile-native viewport baseline scoped to this prototype route only (Hard Rule 1: never touch
// production layout during exploration).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};

export default function Page() {
  return <Harness />;
}
