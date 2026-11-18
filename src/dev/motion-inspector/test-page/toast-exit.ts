/**
 * What the toast demo does once its exit animation is over: hides the toast and frees
 * the button when it finishes, and frees the button alone when it is cancelled, since a
 * cancelled animation's `finished` rejects. The promise it returns never rejects.
 */
export function afterToastExit(
  finished: Promise<unknown>,
  hide: () => void,
  free: () => void,
): Promise<void> {
  return finished.then(
    () => {
      hide();
      free();
    },
    () => {
      free();
    },
  );
}
