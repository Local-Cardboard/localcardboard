import packageJson from "../../package.json" with { type: "json" };

// Bumped once per milestone; Scryfall asks for it in our User-Agent.
export const appVersion: string = packageJson.version;
