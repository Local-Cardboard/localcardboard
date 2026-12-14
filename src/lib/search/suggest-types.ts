import type { SuggestResponse as Suggested } from "@/lib/contract";

type WithoutOk<Reply> = Reply extends unknown ? Omit<Reply, "ok"> : never;

export type SuggestResponse = WithoutOk<Suggested>;
export type Suggestion = Extract<Suggested, { mode: "name" }>["names"][number];
