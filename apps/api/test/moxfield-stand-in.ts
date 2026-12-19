import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { LoopbackEndpoint } from "@/lib/http-client/moxfield";
import { selfSigned } from "./self-signed";

export const DECK_ID = "testDeck00000000000001";
export const DECK_LINK = `https://moxfield.com/decks/${DECK_ID}`;

const FIXTURE = JSON.parse(readFileSync("test/fixtures/moxfield-deck.json", "utf8"));

export function moxfieldDeck(main: { quantity: number; name: string; scryfallId: string }[]) {
  const empty = { count: 0, cards: {} };
  const boards = Object.fromEntries(Object.keys(FIXTURE.boards).map((key) => [key, empty]));
  const cards = main.map(({ quantity, name, scryfallId }) => ({
    quantity,
    boardType: "mainboard",
    finish: "nonFoil",
    card: { scryfall_id: scryfallId, name },
  }));
  boards.mainboard = {
    count: main.reduce((sum, { quantity }) => sum + quantity, 0),
    cards: Object.fromEntries(cards.map((card, index) => [`card${index}`, card])),
  };
  return { ...FIXTURE, boards };
}

export interface MoxfieldStandIn {
  endpoint: LoopbackEndpoint;
  asked: string[];
  answer(status: number, body: unknown, headers?: Record<string, string>): void;
  hold(): { reached: Promise<void>; release(): void };
  close(): Promise<void>;
}

export async function startMoxfieldStandIn(): Promise<MoxfieldStandIn> {
  const { key, cert } = selfSigned("moxfield stand-in", ["*.moxfield.com"]);
  const asked: string[] = [];
  let answer = { status: 500, body: {} as unknown, headers: {} as Record<string, string> };
  let held: { arrived(): void; released: Promise<void> } | undefined;
  const server = createServer({ key, cert }, (request, response) => {
    asked.push(request.url ?? "");
    const reply = () => {
      response.writeHead(answer.status, {
        "content-type": "application/json; charset=utf-8",
        ...answer.headers,
      });
      response.end(JSON.stringify(answer.body));
    };
    if (!held) return reply();
    held.arrived();
    held.released.then(reply, reply);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: { addresses: ["127.0.0.1"], port, ca: cert },
    asked,
    answer(status, body, headers = {}) {
      answer = { status, body, headers };
    },
    hold() {
      let arrived = () => {};
      let release = () => {};
      const reached = new Promise<void>((resolve) => (arrived = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      held = { arrived, released };
      return {
        reached,
        release() {
          held = undefined;
          release();
        },
      };
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}
