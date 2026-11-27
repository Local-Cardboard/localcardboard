import { readFileSync } from "node:fs";
import type { FakeDownloads } from "./command";
import { fakeMtgjson } from "./mtgjson-fixtures";
import { fakeScryfall } from "./scryfall-fixtures";
import { fakeScryfallTags } from "./tag-fixtures";

// Loaded before an import command (runCommand's `downloads`), in place of the network:
// the global fetch, which createHttpClient sends through, answers from the fake Scryfall,
// its tag files and MTGJSON, each changed as the JSON file FAKE_DOWNLOADS names says. A
// URL none of them serves gets a 404.
const file = process.env.FAKE_DOWNLOADS;
if (!file) throw new Error("FAKE_DOWNLOADS names no file: load this through runCommand");
const changes = JSON.parse(readFileSync(file, "utf8")) as FakeDownloads;
const fakes = [
  fakeScryfall(changes.scryfall),
  fakeScryfallTags(changes.tags),
  fakeMtgjson(changes.mtgjson),
];

globalThis.fetch = async (input, init) => {
  for (const fake of fakes) {
    const response = await fake.fetch(input, init);
    if (response.status !== 404) return response;
  }
  return new Response("not found", { status: 404 });
};
