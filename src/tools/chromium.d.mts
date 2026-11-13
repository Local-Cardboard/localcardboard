/** The Chromium the browser tools drive: CHROMIUM_PATH, else the newest under ~/.cache/ms-playwright. */
export function findChromium(): string;
/** The environment to launch Chromium with: TMPDIR=/tmp when the given temp folder is too long for its socket, else `env` as given. */
export function chromiumEnv(
  env?: Record<string, string | undefined>,
): Record<string, string | undefined>;
