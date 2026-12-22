// A JavaScript entry for the preload. If a TypeScript file is preloaded, tsx falls back to
// module.register(), and Node 26 warns about that on stderr in every command a test runs.
import "./refuse-scryfall-lookups.ts";
