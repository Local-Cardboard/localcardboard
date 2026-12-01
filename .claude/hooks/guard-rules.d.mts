export const RULES: Record<string, string>;
export function checkCommand(call: {
  command: string;
  cwd: string | undefined;
  shellArgv?: boolean;
  home: string;
}): { rule: string; reason: string }[];
export function isSecret(path: string, home: string): boolean;
