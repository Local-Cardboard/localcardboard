// Single source of truth for the DNS lookup refusal lives in refuse-scryfall-preload.mjs
// so Node child processes load it as pure JS without TypeScript type-stripping or eager
// application-module imports (LOC-203). Workers import this module through refuse-scryfall.ts.
const preloadModule: string = "./refuse-scryfall-preload.mjs";
const preload = (await import(preloadModule)) as {
  SCRYFALL_ROOTS: readonly string[];
  REFUSES: symbol;
  REFUSAL: string;
  refusalFor: (url: string) => string | undefined;
};

export const { SCRYFALL_ROOTS, REFUSES, REFUSAL, refusalFor } = preload;
