/**
 * Picks the modal hero image's `src` and `srcSet` so 1x and 2x screens reuse the cached `grid`
 * (488x680, native 2.00x Retina at 244px) while 3x screens upgrade to `display` (672x936).
 */
export function heroImageSource(urls: { grid?: string; display?: string }) {
  const src = urls.grid || urls.display;
  const srcSet =
    urls.grid && urls.display && urls.grid !== urls.display
      ? `${urls.grid} 2x, ${urls.display} 3x`
      : undefined;
  return { src, srcSet };
}
