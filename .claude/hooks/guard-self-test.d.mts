type Reply = { code: number; stdout: string; stderr: string };
export type Table = {
  layout: { worktree: string; files: string[]; folders: string[]; links: Record<string, string> };
  rules: { deny: Record<string, string[]>; allow: string[] };
  realCommands: Record<string, string[]>;
};
export const ENFORCE: { default: string; rules: Record<string, string> };
export function readTable(folder: string): Table;
export function makeHome(root: string, layout: Table["layout"]): { home: string; worktree: string };
export function payload(dialect: string, command: string, cwd: string): string;
export function denies(dialect: string, reply: Reply): boolean;
export function passes(dialect: string, reply: Reply): boolean;
export function tableFailures(table: Table, home: string): string[];
