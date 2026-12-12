export interface Answer {
  response: Response;
  late: boolean;
  // The shop link forwarded the player but couldn't store the click. The log line says so,
  // so every lost click is counted.
  clickLost?: true;
}

export function logged<Context extends unknown[]>(
  route: `/api/${string}`,
  handle: (request: Request, ...context: Context) => Promise<Answer>,
): (request: Request, ...context: Context) => Promise<Response> {
  return async (request, ...context) => {
    const time = new Date().toISOString();
    const start = performance.now();
    const log = (status: number, late: boolean, clickLost?: true) => {
      const ms = Math.round(performance.now() - start);
      process.stdout.write(`${JSON.stringify({ time, route, status, ms, late, clickLost })}\n`);
    };
    try {
      const { response, late, clickLost } = await handle(request, ...context);
      log(response.status, late, clickLost);
      return response;
    } catch (error) {
      log(500, false);
      throw error;
    }
  };
}
