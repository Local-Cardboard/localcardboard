export function strayCloses(text: string): string[];
export interface Word {
  text: string;
  quoted: boolean;
  op?: boolean;
}
export function shellWords(command: string): Word[];
export function plainShell(command: string): boolean;
export const PLAIN: string;
export interface Merge {
  pr: string;
  repo: string;
  subject: string | null;
  body: string | null;
  squash: boolean;
  cwd: string;
}
export function mergesIn(
  command: string,
  opts?: { cwd?: string; read?: (path: string) => string },
): { merges: Merge[]; problem: string | null };
export interface PullRequest {
  title: string;
  body: string;
  commits: string[];
}
export function verdict(
  command: string,
  opts?: {
    cwd?: string;
    read?: (path: string) => string;
    github?: (pr: string, repo: string, cwd: string) => PullRequest | null;
  },
): string | null;
