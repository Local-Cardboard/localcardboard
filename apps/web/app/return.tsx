/** The oldest prices, stock and opening hours that going back to the results may show. */
const MAX_AGE_MS = 3 * 60_000;

const guard = (rendered: number) => `(() => {
  if (location.pathname !== "/") return;
  const back = performance.getEntriesByType("navigation")[0]?.type === "back_forward";
  // The server's clock can differ from the player's, so use it only for a page from disk.
  const from = back ? ${rendered} : Date.now() - performance.now();
  const old = () => {
    const age = Date.now() - from;
    return !(age > -10000 && age <= ${MAX_AGE_MS});
  };
  const hide = () => (document.documentElement.style.visibility = "hidden");
  const reload = () => location.reload();
  addEventListener("pageshow", ({ persisted }) => {
    if (!persisted) return;
    // Show this page's search again, not the one that followed it.
    document.querySelectorAll("[role=search]").forEach((form) => form.reset());
    if (!old()) return dispatchEvent(new Event("return"));
    hide();
    reload();
  });
  if (!back || !old()) return;
  hide();
  // Reloading before the browser puts the scroll position back would lose it.
  if (document.readyState !== "loading" || scrollY > 0) return reload();
  addEventListener("scroll", reload, { once: true });
  addEventListener("DOMContentLoaded", reload, { once: true });
})()`;

/**
 * Going back can show results the browser kept, in memory or on disk. This loads them again if they
 * are too old. A reload isn't going back, so it can't repeat.
 *
 * It's inline so it works after a deploy removes the page's other files. It holds back the first
 * drawing, so an old price never flashes up, but not the rest of the page's loading.
 *
 * For a page that isn't too old, it says "return", so an open card can ask for its stock again.
 */
export function ReloadOldResults() {
  return (
    <script
      type="module"
      async
      blocking="render"
      dangerouslySetInnerHTML={{ __html: guard(Date.now()) }}
    />
  );
}
