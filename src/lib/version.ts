import packageJson from "../../package.json" with { type: "json" };

// Bumped by each milestone that changes what runs in production, and its last number for
// any fix that changes how we talk to Scryfall or MTGJSON (decision 36); Scryfall asks
// for it in our User-Agent.
export const appVersion: string = packageJson.version;
