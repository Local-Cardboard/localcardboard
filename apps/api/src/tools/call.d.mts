export function commandWords(line: string): string[][];
export function commandsWithInput(line: string): { words: string[]; input: string | undefined }[];
export function shellInput(words: readonly string[]): { line?: string; stdin?: boolean };
export function unwrap(words: readonly string[]): { words: string[]; line?: string };
