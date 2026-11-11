// What a run of the motion inspector's browser checks is told through the
// environment (usage: ../motion-inspector-check.mjs). No side effects.

export const BASE = process.env.MOTION_CHECK_URL ?? "http://127.0.0.1:3000";
export const TEST_PAGE = `${BASE}/motion-test`;
// Agentation keeps a page's annotations under its path.
export const ANNOTATIONS_KEY = "feedback-annotations-/motion-test";
export const VERBOSE = !!process.env.MOTION_CHECK_VERBOSE;
// Unset: the process only starts one run per density.
export const DENSITY = process.env.MOTION_CHECK_DENSITY
  ? Number(process.env.MOTION_CHECK_DENSITY)
  : null;
export const REPEAT = Math.max(1, Number(process.env.MOTION_CHECK_REPEAT) || 1);
export const SERIAL = !!process.env.MOTION_CHECK_SERIAL;
// Set on the runs the process starts, one per density and repeat.
export const IS_RUN = !!process.env.MOTION_CHECK_RUN;
