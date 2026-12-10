// Every API route answers through `logged`, which writes one JSON line to stdout per
// request. The line never holds the request's address, as its query string holds what
// the player typed.

export interface Answer {
  response: Response;
  // True when the handler cut its answer short at its time limit.
  late: boolean;
}

export function logged(
  route: `/api/${string}`,
  handle: (request: Request) => Promise<Answer>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const time = new Date().toISOString();
    const start = performance.now();
    const log = (status: number, late: boolean) => {
      const ms = Math.round(performance.now() - start);
      process.stdout.write(`${JSON.stringify({ time, route, status, ms, late })}\n`);
    };
    try {
      const { response, late } = await handle(request);
      log(response.status, late);
      return response;
    } catch (error) {
      log(500, false);
      throw error;
    }
  };
}
