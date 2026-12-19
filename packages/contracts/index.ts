// Keep the published, standalone file as the one generated source during the migration.
import type { Suggested } from "../../docs/api/contract";
export type * from "../../docs/api/contract";
export type NamedSuggestions = Exclude<Suggested, { mode: "syntax" }>;
