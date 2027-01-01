"use client";

import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";

export function Header({ children }: { children: ReactNode }) {
  return (
    <header>
      {children} <Dialog.Close>Close</Dialog.Close>
    </header>
  );
}
