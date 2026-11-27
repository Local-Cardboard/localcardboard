import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { HttpClient } from "@/lib/http-client";
import { refusesScryfall } from "@/lib/http-client/scryfall-refusal";
import { type SearchAnswer, searchScryfall, type SearchOptions } from "./search";

// Scryfall's answers to searches, saved by query and options, so a re-run of the same
// searches (npm run scryfall:search, npm run side-by-side) asks Scryfall only for the
// ones it hasn't answered since its last card file (LOC-170). Scryfall publishes new card
// files near 10:00 and 22:00 UTC, so an answer is kept until the next of those: each half
// day's answers are a folder of their own, named for when it began. A search that does
// go out is sent as any other, in the machine's turn (decision 139).

// One folder for every process this account runs, as the machine's pace is. Off when
// undefined: in every test and every command a test runs, which may not send to Scryfall
// either, so no test reads a real answer or saves a fake one where real runs read them.
// test/fake-downloads.ts points it at a test's own folder instead.
export const savedScryfallAnswers: { dir: string | undefined } = {
  dir: refusesScryfall()
    ? undefined
    : join(userInfo().homedir, ".cache", "localcardboard", "scryfall-answers"),
};

export interface Answered {
  answer: SearchAnswer;
  // When Scryfall gave the answer, for one answered from a saved one; undefined when it
  // was asked now.
  savedAt?: Date;
}

// The hours, UTC, at which Scryfall publishes its card files (seen Nov 4, 2026).
const NEW_FILE_HOURS_UTC = [10, 22];

// When the half day `at` falls in began: the latest of those hours at or before it.
function halfDayStart(at: Date): Date {
  const start = new Date(at);
  const hour = NEW_FILE_HOURS_UTC.findLast((hours) => hours <= at.getUTCHours());
  if (hour === undefined) start.setUTCDate(start.getUTCDate() - 1);
  start.setUTCHours(hour ?? NEW_FILE_HOURS_UTC.at(-1)!, 0, 0, 0);
  return start;
}

// A half day's folder, named for when it began: 2026-11-27T10Z.
const folderOf = (start: Date) => `${start.toISOString().slice(0, 13)}Z`;

const HALF_DAY_FOLDER = /^\d{4}-\d{2}-\d{2}T\d{2}Z$/;

// What a saved answer's file holds, read back as it was written. One that doesn't read
// back so, such as one an older checkout wrote, is asked again.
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
  // Send every search, saving its answer over any saved one.
  askAgain?: boolean;
  dir?: string | undefined;
  now?: () => Date;
}

// searchScryfall, answering a search asked since Scryfall's last card file from its saved
// answer. Answers are saved whether Scryfall found cards, found none or refused the
// search; a failed request saves nothing.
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
    // Written beside it, then renamed over it, so a process reading it at the same time
    // reads the old answer or the new one, never half of one.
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

// Removes the half days' folders from before the last one: a process that began in the
// last one may still be saving to its folder.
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

// A saved answer's time on this machine's clock, as HH:MM.
export function savedTime(savedAt: Date): string {
  return savedAt.toTimeString().slice(0, 5);
}
