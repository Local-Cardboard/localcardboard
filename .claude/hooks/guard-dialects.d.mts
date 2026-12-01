export const DIALECTS: readonly string[];
export function parseCall(
  dialect: string,
  text: string,
): { command: string; cwd: string | undefined; shellArgv?: boolean };
export function answer(
  dialect: string,
  reason: string | undefined,
): { code: number; stdout: string; stderr: string };
