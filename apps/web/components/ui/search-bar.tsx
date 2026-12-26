import { type ReactNode, useId } from "react";
import { Button } from "./button";

type SearchBarProps = {
  /** The page that shows the results. */
  action: string;
  query?: string;
  /** Other values to keep in the results page's address. */
  keep?: Record<string, string>;
  /** Why this search can't run. */
  error?: string;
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
  error,
  invalid,
  errorId: givenErrorId,
  alert,
}: SearchBarProps) {
  const generatedId = useId();
  const errorId = givenErrorId ?? generatedId;
  const isInvalid = Boolean(error || invalid);
  return (
    <form action={action} role="search" className="grid gap-2">
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div
        className={`flex gap-1 rounded-control border bg-surface-raised p-1 outline-offset-2 outline-border-strong has-[input:focus-visible]:outline-2 has-[~[role=alert]]:border-danger ${isInvalid ? "border-danger" : "border-border-strong"}`}
      >
        <input
          key={query}
          type="search"
          name="q"
          defaultValue={query}
          aria-label="Card search"
          aria-invalid={isInvalid ? true : undefined}
          aria-describedby={isInvalid ? errorId : undefined}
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
      {error && (
        <p id={errorId} role="alert" className="text-danger">
          {error}
        </p>
      )}
      {alert}
    </form>
  );
}
