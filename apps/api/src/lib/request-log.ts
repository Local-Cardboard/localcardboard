import type { RESPONSES } from "./contract";

type RouteLabel<T> = T extends `${string} /api/${infer Path}`
  ? Path extends `${infer Area}/${string}`
    ? `/api/${Area}`
    : `/api/${Path}`
  : never;
type LogRoute = RouteLabel<keyof typeof RESPONSES> | "/api/health" | "/api/set-symbols";

/** A route handler's response, plus what the request log records about it. */
export interface Answer {
  response: Response;
  late: boolean;
  // The shop link forwarded the player, but Postgres never confirmed that it stored the
  // click. The log line says so, so every lost click is counted, and so is a stored one
  // whose confirmation was lost.
  clickLost?: true;
  repeat?: true;
}

/** Wraps a route handler so that each request writes one JSON line to stdout. */
export function logged<Context extends unknown[]>(
  route: LogRoute,
  handle: (request: Request, ...context: Context) => Promise<Answer>,
): (request: Request, ...context: Context) => Promise<Response> {
  return async (request, ...context) => {
    const time = new Date().toISOString();
    const start = performance.now();
    const log = (status: number, { late, clickLost, repeat }: Omit<Answer, "response">) => {
      const ms = Math.round(performance.now() - start);
      process.stdout.write(
        `${JSON.stringify({ time, route, status, ms, late, clickLost, repeat })}\n`,
      );
    };
    try {
      const answer = await handle(request, ...context);
      log(answer.response.status, answer);
      return answer.response;
    } catch (error) {
      log(500, { late: false });
      throw error;
    }
  };
}
