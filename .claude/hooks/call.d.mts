export function locatedCommandWords(source: string): {
  words: string[];
  lines: number[];
  heredoc?: { line: number; body: string };
}[];
export function readsStdin(words: readonly string[]): boolean;
export function shellLine(words: readonly string[]): string | undefined;
export function withoutWrappers(words: readonly string[]): string[];
