export const area = "rounded-control bg-surface-shops text-content-on-shops";

export function Loading() {
  return (
    <div role="status" className={area}>
      <span className="sr-only">Loading shop stock…</span>
      {[0, 1, 2].map((row) => (
        <div
          key={row}
          aria-hidden="true"
          className={`grid gap-2 px-4 py-3 motion-safe:animate-pulse ${row > 0 ? "border-t border-content-on-shops/14" : ""}`}
        >
          <span className="h-4.5 w-1/2 rounded-inner bg-content-on-shops/12" />
          <span className="h-4.5 w-4/5 rounded-inner bg-content-on-shops/12" />
        </div>
      ))}
    </div>
  );
}
