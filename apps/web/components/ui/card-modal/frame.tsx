"use client";

import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";

export function Header({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <header>
      <div>{children}</div>
      {actions}
      <Dialog.Close>Close</Dialog.Close>
    </header>
  );
}
