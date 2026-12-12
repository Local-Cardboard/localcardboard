import { DaemonUnavailable } from "@/db/search/daemon-client";
import type { Answer } from "@/lib/request-log";

export function daemonFailure(error: unknown): Answer {
  if (!(error instanceof DaemonUnavailable)) throw error;
  return {
    response: Response.json(
      { error: "search daemon unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    ),
    late: false,
  };
}
