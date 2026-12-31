/** Rows shaped like the shops that follow. */
export function Loading() {
  return (
    <div role="status">
      <span className="sr-only">Loading shop stock…</span>
      {[0, 1, 2].map((row) => (
        <div
          key={row}
          aria-hidden="true"
          className="mx-4 grid gap-2 border-b border-border py-4 md:mx-6 motion-safe:animate-pulse"
        >
          <span className="flex justify-between">
            <span className="h-6 w-1/3 rounded-inner bg-surface-sunken" />
            <span className="h-8 w-15 bg-surface-sunken" />
          </span>
          <span className="h-4.5 w-1/2 rounded-inner bg-surface-sunken" />
        </div>
      ))}
    </div>
  );
}
