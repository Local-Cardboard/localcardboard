import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { HttpClient } from "@/lib/http-client";
import { refusesScryfall } from "@/lib/http-client/scryfall-refusal";
import { type SearchAnswer, searchScryfall, type SearchOptions } from "./search";

export const savedScryfallAnswers: { dir: string | undefined } = {
  dir: refusesScryfall()
    ? undefined
    : join(userInfo().homedir, ".cache", "localcardboard", "scryfall-answers"),
};

export interface Answered {
  answer: SearchAnswer;
  savedAt?: Date;
}

// The hours, UTC, at which Scryfall publishes its card files (seen Nov 4, 2026).
const NEW_FILE_HOURS_UTC = [10, 22];

function halfDayStart(at: Date): Date {
  const start = new Date(at);
  const hour = NEW_FILE_HOURS_UTC.findLast((hours) => hours <= at.getUTCHours());
  if (hour === undefined) start.setUTCDate(start.getUTCDate() - 1);
  start.setUTCHours(hour ?? NEW_FILE_HOURS_UTC.at(-1)!, 0, 0, 0);
  return start;
}

const folderOf = (start: Date) => `${start.toISOString().slice(0, 13)}Z`;

const HALF_DAY_FOLDER = /^\d{4}-\d{2}-\d{2}T\d{2}Z$/;

const savedShape: z.ZodType<{ savedAt: string; answer: SearchAnswer }> = z.object({
  savedAt: z.iso.datetime(),
  answer: z.object({
    total: z.number(),
    warnings: z.array(z.string()),
    cards: z.array(
      z.object({
        name: z.string(),
        printing: z.object({
          scryfallId: z.string(),
          setCode: z.string(),
          collectorNumber: z.string(),
          releasedAt: z.string(),
          lang: z.string(),
        }),
      }),
    ),
    hasMore: z.literal(true).optional(),
    details: z.string().optional(),
    refused: z.literal(true).optional(),
  }),
});

interface SavingOptions {
  askAgain?: boolean;
  dir?: string | undefined;
  now?: () => Date;
}

export function savingSearch(client: HttpClient, options: SavingOptions = {}) {
  const { askAgain = false, dir = savedScryfallAnswers.dir, now = () => new Date() } = options;
  let pruned = false;

  return async (query: string, searchOptions: SearchOptions = {}): Promise<Answered> => {
    if (dir === undefined) return { answer: await searchScryfall(client, query, searchOptions) };
    const start = halfDayStart(now());
    const folder = join(dir, folderOf(start));
    const key = JSON.stringify([
      query,
      searchOptions.unique ?? null,
      searchOptions.includeExtras ?? false,
      searchOptions.page ?? 1,
    ]);
    const keyHash = createHash("sha256").update(key).digest("hex");
    const file = join(folder, `${keyHash}.json`);
    if (!askAgain) {
      const saved = await readSaved(file);
      if (saved) return saved;
    }
    const answer = await searchScryfall(client, query, searchOptions);
    await mkdir(folder, { recursive: true });
    const written = `${file}.${process.pid}.tmp`;
    await writeFile(written, JSON.stringify({ savedAt: now().toISOString(), answer }));
    await rename(written, file);
    if (!pruned) {
      pruned = true;
      await prune(dir, start);
    }
    return { answer };
  };
}

async function prune(dir: string, start: Date) {
  const kept = [folderOf(start), folderOf(halfDayStart(new Date(start.getTime() - 1)))];
  for (const name of await readdir(dir)) {
    if (HALF_DAY_FOLDER.test(name) && !kept.includes(name)) {
      await rm(join(dir, name), { recursive: true, force: true });
    }
  }
}

async function readSaved(file: string): Promise<Answered | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const saved = savedShape.safeParse(JSON.parse(text));
  if (!saved.success) return undefined;
  return { answer: saved.data.answer, savedAt: new Date(saved.data.savedAt) };
}

export function savedTime(savedAt: Date): string {
  return savedAt.toTimeString().slice(0, 5);
}
