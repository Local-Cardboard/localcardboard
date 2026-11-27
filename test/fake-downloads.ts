import { appendFileSync, readFileSync } from "node:fs";
import type { FakeDownloads } from "./command";
import { fakeMtgjson } from "./mtgjson-fixtures";
import { fakeScryfall } from "./scryfall-fixtures";
import { fakeScryfallTags } from "./tag-fixtures";

// Loaded before an import command (runCommand's `downloads`), in place of the network:
// the global fetch, which createHttpClient sends through, answers from the fake Scryfall,
// its tag files and MTGJSON, each changed as the JSON file FAKE_DOWNLOADS names says. A
// URL none of them serves gets a 404. With FAKE_REQUEST_LOG set, each request's time and
// URL are added to the file it names, one JSON line each, so a test can see how they
// were spaced.
const file = process.env.FAKE_DOWNLOADS;
if (!file) throw new Error("FAKE_DOWNLOADS names no file: load this through runCommand");
const changes = JSON.parse(readFileSync(file, "utf8")) as FakeDownloads;
const fakes = [
  fakeScryfall(changes.scryfall),
  fakeScryfallTags(changes.tags),
  fakeMtgjson(changes.mtgjson),
];

const requestLog = process.env.FAKE_REQUEST_LOG;

globalThis.fetch = async (input, init) => {
  if (requestLog) {
    appendFileSync(requestLog, JSON.stringify({ at: Date.now(), url: String(input) }) + "\n");
  }
  for (const fake of fakes) {
    const response = await fake.fetch(input, init);
    if (response.status !== 404) return response;
  }
  return new Response("not found", { status: 404 });
};
