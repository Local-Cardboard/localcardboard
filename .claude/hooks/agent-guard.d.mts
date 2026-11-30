type Mode = { default: string; rules: Record<string, string> };
type Reply = { code: number; stdout: string; stderr: string };
export const DEFAULT_MODE: Mode;
export function guardHome(env?: Record<string, string | undefined>): string;
export function readMode(folder: string): { mode: Mode; error?: string };
export function modeFromText(text: string | undefined): ReturnType<typeof readMode>;
export function ruleMode(mode: Mode, rule: string): string;
export function decide(
  dialect: string,
  stdin: string | Error,
  options: { mode: Mode; home: string },
): {
  command: string | undefined;
  hits: { rule: string; reason: string; mode: string }[];
  reply: Reply;
};
