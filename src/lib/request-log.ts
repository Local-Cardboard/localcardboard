export interface Answer {
  response: Response;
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
