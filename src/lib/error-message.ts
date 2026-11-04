// A thrown value's message, for a run log or a command's one line of output.
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
