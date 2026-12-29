import type { ReactNode } from "react";
import { Button } from "./button";

type SearchBarProps = {
  /** The page that shows the results. */
  action: string;
  query?: string;
  /** Other values to keep in the results page's address. */
  keep?: Record<string, string>;
  /** Marks the field invalid when a refusal alert streams in separately via `alert`. */
  invalid?: boolean;
  /** Shared ID linking the field to a streamed refusal alert. */
  errorId?: string;
  /** Streamed refusal alert rendered below the field. */
  alert?: ReactNode;
};

export function SearchBar({
  action,
  query = "",
  keep = {},
  invalid,
  errorId,
  alert,
}: SearchBarProps) {
  return (
    <form action={action} role="search" className="grid gap-2">
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div
        className={`flex gap-1 rounded-control border bg-surface-raised p-1 outline-offset-2 outline-border-strong has-[input:focus-visible]:outline-2 has-[~[role=alert]]:border-danger ${invalid ? "border-danger" : "border-border-strong"}`}
      >
        <input
          key={query}
          type="search"
          name="q"
          defaultValue={query}
          aria-label="Card search"
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? errorId : undefined}
          placeholder="Search for a card"
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="h-11 min-w-0 grow px-3 outline-none placeholder:text-content-tertiary"
        />
        <Button type="submit" inField>
          Search
        </Button>
      </div>
      {alert}
    </form>
  );
}
