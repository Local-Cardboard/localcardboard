export function strayCloses(text: string): string[];
export function messageOf(
  command: string,
  opts?: {
    cwd?: string;
    read?: (path: string) => string;
    github?: (pr: string, cwd: string) => string | null;
  },
): string | null;
