export function strayCloses(text: string): string[];
export function shellWords(command: string): string[];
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
): Merge[];
export interface PullRequest {
  title: string;
  body: string;
  commits: string[];
}
export function landing(
  command: string,
  opts?: {
    cwd?: string;
    read?: (path: string) => string;
    github?: (pr: string, repo: string, cwd: string) => PullRequest | null;
  },
): (string | null)[];
