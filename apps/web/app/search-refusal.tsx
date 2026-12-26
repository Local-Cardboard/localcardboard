"use client";

import { createContext, type ReactNode, useContext, useEffect, useId, useState } from "react";
import { SearchBar } from "../components/ui/search-bar";

type RefusalState = {
  errorId: string;
  invalid: boolean;
  setInvalid: (invalid: boolean) => void;
};

const Context = createContext<RefusalState | null>(null);

/** Connects a streamed refusal alert to the search bar already rendered in the shell. */
export function SearchShell({ children }: { children: ReactNode }) {
  const errorId = useId();
  const [invalid, setInvalid] = useState(false);
  return <Context value={{ errorId, invalid, setInvalid }}>{children}</Context>;
}

export function ShellSearchBar({
  action,
  query,
  keep,
  alert,
}: {
  action: string;
  query: string;
  keep: Record<string, string>;
  alert: ReactNode;
}) {
  const refusal = useContext(Context);
  return (
    <SearchBar
      action={action}
      query={query}
      keep={keep}
      invalid={refusal?.invalid}
      errorId={refusal?.errorId}
      alert={alert}
    />
  );
}

/** Renders the streamed refusal message beside the search bar and marks its field invalid. */
export function RefusalAlert({ message }: { message: string }) {
  const refusal = useContext(Context);
  const setInvalid = refusal?.setInvalid;
  useEffect(() => {
    setInvalid?.(true);
    return () => setInvalid?.(false);
  }, [setInvalid]);
  return (
    <p id={refusal?.errorId} role="alert" className="text-danger">
      {message}
    </p>
  );
}
