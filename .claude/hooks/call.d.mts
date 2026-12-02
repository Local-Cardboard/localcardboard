export function locatedCommandWords(source: string): {
  words: string[];
  lines: number[];
  endLines: number[];
  heredoc?: { line: number; body: string };
}[];
export function readsStdin(words: readonly string[]): boolean;
export function shellLine(words: readonly string[]): string | undefined;
export function unwrap(words: readonly string[]): { words: string[]; line?: string };
