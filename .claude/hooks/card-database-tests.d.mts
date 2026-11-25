export const CARD_DATABASE_RULE: string;
export function isTestCommand(command: string): boolean;
export function isTestArgv(argv: readonly string[]): boolean;
export function runsTestsOnCardDatabase(line: unknown): boolean;
