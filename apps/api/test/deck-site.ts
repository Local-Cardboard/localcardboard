import { closeDbs, getDb } from "@/db/client";
import type { Db } from "@/db/query";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import type { LoopbackEndpoint } from "@/lib/http-client/moxfield";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";

// One site process for deck-submission.test.ts, which forks two and talks to them over
// IPC. It reads links only from the stand-in the test names.

export interface DeckSitePost {
  number: number;
  headers: Record<string, string>;
  body: string;
  endpoint: LoopbackEndpoint;
  // Never finish the stock check, so the test can stop this process in the middle of one.
  hang?: boolean;
}

export type DeckSiteCommand = DeckSitePost | { reset: true };

export type DeckSiteEvent =
  | { event: "ready" }
  | { event: "reset" }
  | { event: "check" }
  | { event: "reply"; number: number; status: number; body: { refusal?: string } };

const tell = (event: DeckSiteEvent) => process.send!(event);
const never = { transaction: () => new Promise<never>(() => {}) } as unknown as Db;

async function answer({ number, headers, body, endpoint, hang }: DeckSitePost) {
  if (!endpoint) throw new Error("Name the stand-in: this process never reads a real link");
  const { response } = await answerDeck(
    (pool) => {
      if (pool !== "deck") return getDb(pool);
      tell({ event: "check" });
      return hang ? never : getDb(pool);
    },
    new Request("http://127.0.0.1/api/deck", { method: "POST", headers, body }),
    { endpoint },
  );
  tell({ event: "reply", number, status: response.status, body: await response.json() });
}

process.on("message", (message: DeckSiteCommand) => {
  if ("reset" in message) {
    resetDeckSubmissions();
    resetMoxfieldGate();
    tell({ event: "reset" });
    return;
  }
  void answer(message);
});
process.on("disconnect", () => void closeDbs().then(() => process.exit()));
tell({ event: "ready" });
