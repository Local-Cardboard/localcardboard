import { appendFileSync, readFileSync } from "node:fs";
import { createScryfallPace, scryfallPace } from "@/lib/http-client/scryfall-pace";
import {
  scryfallRequestHeaders,
  scryfallTransport,
  validateRequestHeaders,
} from "@/lib/http-client/scryfall-transport";
import { savedScryfallAnswers } from "@/lib/scryfall/saved-answers";
import type { FakeDownloads } from "./command";
import { fakeMtgjson } from "./mtgjson-fixtures";
import { fakeScryfall } from "./scryfall-fixtures";
import { fakeScryfallTags } from "./tag-fixtures";

// Loaded before an import command (runCommand's `downloads`), in place of the network:
// the global fetch and Scryfall's transport, which createHttpClient sends through, answer
// from the fake Scryfall, its tag files and MTGJSON, each changed as the JSON file
// FAKE_DOWNLOADS names says. A URL none of them serves gets a 404. With FAKE_REQUEST_LOG
// set, each request's time and URL are added to the file it names, one JSON line each,
// so a test can see how they were spaced.
//
// Nothing reaches Scryfall, so no request takes a turn in the machine's folder. With
// FAKE_SCRYFALL_PACE set, requests to Scryfall take real turns in the folder it names,
// on the real clock; without it they go at once. Scryfall's answers to searches are saved
// in the folder FAKE_SCRYFALL_ANSWERS names, and not at all without it.
const file = process.env.FAKE_DOWNLOADS;
if (!file) throw new Error("FAKE_DOWNLOADS names no file: load this through runCommand");
const changes = JSON.parse(readFileSync(file, "utf8")) as FakeDownloads;
const fakes = [
  fakeScryfall(changes.scryfall),
  fakeScryfallTags(changes.tags),
  fakeMtgjson(changes.mtgjson),
];

const requestLog = process.env.FAKE_REQUEST_LOG;

const answer: typeof fetch = async (input, init) => {
  if (requestLog) {
    appendFileSync(requestLog, JSON.stringify({ at: Date.now(), url: String(input) }) + "\n");
  }
  for (const fake of fakes) {
    const response = await fake.fetch(input, init);
    if (response.status !== 404) return response;
  }
  return new Response("not found", { status: 404 });
};
globalThis.fetch = answer;
scryfallTransport.open = async (url, requestHeaders) => {
  const headers = scryfallRequestHeaders(requestHeaders);
  validateRequestHeaders(headers);
  return () => answer(url, { headers });
};
// The fakes stand in for Scryfall here, so the client may send to its hosts.
delete process.env.REFUSE_SCRYFALL;

const paceFolder = process.env.FAKE_SCRYFALL_PACE;
const pace = paceFolder
  ? createScryfallPace({ dir: paceFolder })
  : { send: <T>(request: () => Promise<T>) => request(), pause: async () => {} };
scryfallPace.send = pace.send;
scryfallPace.pause = pace.pause;
savedScryfallAnswers.dir = process.env.FAKE_SCRYFALL_ANSWERS;
