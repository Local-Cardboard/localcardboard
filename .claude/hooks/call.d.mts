export function locatedCommandWords(source: string): { line: number; words: string[] }[];
export function shellLine(words: readonly string[]): string | undefined;
export function withoutWrappers(words: readonly string[]): string[];
