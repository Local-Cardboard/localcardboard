export function commandWords(line: string): string[][];
export function shellLine(words: readonly string[]): string | undefined;
export function unwrap(words: readonly string[]): { words: string[]; line?: string };
