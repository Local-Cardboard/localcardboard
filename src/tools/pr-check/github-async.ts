import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { GithubError, ghFailure } from "./github";

// #377 (B2): githubGets runs gh one call at a time, and each call costs about
// half a second (the gh wrapper fetches a fresh token every time). These are the
// same plain GETs, run without blocking, so a caller can have several in flight.

/** Runs gh with these arguments and resolves to what it printed. */
export type GhAsync = (args: string[]) => Promise<string>;

const execFileAsync = promisify(execFile);

export const ghAsync: GhAsync = async (args) =>
  (await execFileAsync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout;

const REPO = "repos/{owner}/{repo}"; // gh fills these in from the clone

/** githubGets' get and getAll, each resolving instead of blocking. */
export function githubGetsAsync(run: GhAsync = ghAsync) {
  const get = async <T>(path: string): Promise<T> => {
    let out: string;
    try {
      out = await run(["api", `${REPO}/${path}`]);
    } catch (error) {
      throw ghFailure(error);
    }
    return JSON.parse(out) as T;
  };
  const getAll = async <T>(path: string): Promise<T[]> => {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const paged = `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`;
      const got = await get<unknown>(paged);
      if (!Array.isArray(got))
        throw new GithubError(`expected a list from ${REPO}/${paged}`, false);
      all.push(...(got as T[]));
      if (got.length < 100) return all;
    }
  };
  return { get, getAll };
}

/**
 * Each item through `work`, at most `limit` at once; the results keep the items'
 * order. After the first failure no new item starts, and that failure is thrown.
 */
export async function mapAtMost<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await work(items[i]!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
