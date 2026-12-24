import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { deckSubmissionHeaders } from "@/lib/contract";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import {
  resetSubmissionSweep,
  submissionAttempt,
  sweepSubmissions,
} from "@/lib/deck/submission-claims";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "../db";
import { after, type Row } from "./pr1167-submissions-posts";

// Claim: each statement on deck_submission does to a row what `after` says, for every kind of row,
// and two sessions at once leave what one after the other would. So pr1167-submissions.test.ts,
// which uses `after`, plays by Postgres's rules (#1167).
//
// Bounds: a row's only parts are its age against 24 hours and whether recovered_at is set. Two
// sessions stop once their statement has its snapshot but no row yet, and before their commit.
// LCB_PROOFS=full takes them through all 20 orders of these steps for every kind of row.

const full = process.env.LCB_PROOFS === "full";
// Vitest's 5 s is too short for this on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await database.rows(sql`TRUNCATE deck_submission`);
});

afterEach(() => {
  resetSubmissionSweep();
  resetDeckSubmissions();
});

afterAll(async () => {
  await database.rows(sql`TRUNCATE deck_submission`);
  await database.close();
});

interface Kind extends Row {
  age: string;
  expired: boolean;
}

const KINDS: (Kind | undefined)[] = [
  undefined,
  ...[false, true].flatMap((recovered) => [
    { age: "0", expired: false, recovered },
    { age: "23 hours 59 minutes 50 seconds", expired: false, recovered },
    { age: "24 hours", expired: true, recovered },
    { age: "8 days", expired: true, recovered },
  ]),
];

async function put(kind: Kind | undefined): Promise<string> {
  const id = randomUUID();
  if (kind) {
    await database.rows(sql`INSERT INTO deck_submission (id, claimed_at, recovered_at)
      SELECT ${id}, at, CASE WHEN ${kind.recovered} THEN at END
      FROM (SELECT now() - ${kind.age}::interval AS at) AS old`);
  }
  return id;
}

async function read(id: string) {
  const [row] = await database.rows<{ recovered: boolean; fresh: boolean; expired: boolean }>(sql`
    SELECT recovered_at IS NOT NULL AS recovered, claimed_at > now() - interval '1 minute' AS fresh,
      claimed_at <= now() - interval '24 hours' AS expired
    FROM deck_submission WHERE id = ${id}`);
  return row;
}

// A claim on an expired row is a claim on none.
function claimed(kind: Kind | undefined, recovery: boolean): [Row, boolean] {
  const held = kind && !kind.expired ? { recovered: kind.recovered } : undefined;
  const [row, changed] = after(held, recovery ? "claim recovery" : "claim original");
  return [row!, changed];
}

describe("a claim", () => {
  it("takes no row, an expired one or an original's for a recovery, and nothing else", async () => {
    for (const kind of KINDS) {
      for (const recovery of [false, true]) {
        const id = await put(kind);
        const said = await submissionAttempt(() => database.db, id, { recovery }).claim();
        const [row, changed] = claimed(kind, recovery);
        const label = `${JSON.stringify(kind)}, ${recovery ? "recovery" : "original"}`;
        expect(said, label).toBe(changed ? "claimed" : "used");
        // An unexpired row keeps its time, so a recovery doesn't start another 24 hours.
        const fresh = kind === undefined || kind.expired || kind.age === "0";
        expect(await read(id), label).toEqual({ ...row, fresh, expired: false });
      }
    }
  });

  it("is given back only while no recovery took it since, whatever became of the row", async () => {
    for (const recovery of [false, true]) {
      for (const kind of KINDS) {
        const id = await put(undefined);
        const attempt = submissionAttempt(() => database.db, id, { recovery });
        expect(await attempt.claim()).toBe("claimed");
        await database.rows(sql`TRUNCATE deck_submission`);
        if (kind)
          await database.rows(sql`INSERT INTO deck_submission (id, claimed_at, recovered_at)
            SELECT ${id}, at, CASE WHEN ${kind.recovered} THEN at END
            FROM (SELECT now() - ${kind.age}::interval AS at) AS old`);
        await attempt.release();
        const [row] = after(kind, recovery ? "free recovery" : "free original");
        const left = await read(id);
        expect(left && { recovered: left.recovered }).toEqual(row && { recovered: row.recovered });
        // A second release sends nothing.
        if (left) await database.rows(sql`UPDATE deck_submission SET recovered_at = NULL`);
        await attempt.release();
        expect((await read(id)) === undefined).toBe(left === undefined);
      }
    }
  });
});

describe("a submission ID", () => {
  it("is one row however its letters are written", async () => {
    // Every text the header takes that differs from this one in one place, in both cases.
    const base = "3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e";
    const digits = "0123456789abcdefABCDEF";
    const header = deckSubmissionHeaders.shape["Deck-Submission-ID"];
    const texts = [base, base.toUpperCase()].flatMap((text) =>
      [...text].flatMap((_, place) =>
        [...digits].map((digit) => text.slice(0, place) + digit + text.slice(place + 1)),
      ),
    );
    const taken = texts.filter((text) => header.safeParse(text).success);
    expect(taken.length).toBe(2 * (30 * 22 + 6 + 1));
    const rows = await database.rows<{ typed: string; id: string }>(sql`
      SELECT typed, typed::uuid::text AS id
      FROM json_array_elements_text(${JSON.stringify(taken)}::text::json) AS typed`);
    // The site remembers an ID by its lower case text.
    for (const { typed, id } of rows) expect(id).toBe(typed.toLowerCase());
  });
});

describe("a deck check that Postgres fails", () => {
  it("throws an error that names no card, since the site logs it", async () => {
    // The statement then finds none of the site's tables.
    const transaction = (work: (tx: Db) => Promise<unknown>) =>
      database.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL search_path = pg_catalog`);
        return work(tx);
      });
    const list = "1 Canary Of The Log";
    const request = new Request("http://127.0.0.1/api/deck", {
      method: "POST",
      body: JSON.stringify({ list }),
    });
    const error = await answerDeck(() => ({ transaction }) as unknown as Db, request).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    const text = inspect(error, { depth: null, maxStringLength: null, showHidden: true });
    expect(text).toContain('relation "card_printing" does not exist');
    expect(text).not.toContain("Canary");
  });
});

describe("the sweep", () => {
  it("deletes expired rows and no others", async () => {
    const ids = await Promise.all(KINDS.slice(1).map(put));
    expect(await sweepSubmissions(() => database.db, 3)).toBe(true);
    const kept = KINDS.slice(1).map((kind) => !kind!.expired);
    expect(await Promise.all(ids.map(async (id) => (await read(id)) !== undefined))).toEqual(kept);
  });
});

describe.runIf(hasRealPostgres)("two sessions on one row", () => {
  const PAUSE = 1_167;
  let sessions: { client: postgres.Sql; db: Db; pid: number }[];
  let watch: postgres.Sql;

  beforeAll(async () => {
    const open = () => postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    watch = open();
    sessions = [];
    for (const number of [0, 1]) {
      const client = open();
      await client`SELECT set_config('lcb.pause', ${String(PAUSE + number)}, false)`;
      const [{ pid }] = (await client`SELECT pg_backend_pid() AS pid`) as unknown as [
        { pid: number },
      ];
      sessions.push({ client, db: drizzle({ client }), pid });
    }
    // Fires after the statement takes its snapshot and before it reads a row.
    await database.rows(sql`CREATE FUNCTION lcb_pause() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(nullif(current_setting('lcb.pause', true), '')::bigint);
        RETURN NULL;
      END $$`);
    await database.rows(sql`CREATE TRIGGER lcb_pause BEFORE INSERT OR UPDATE OR DELETE
      ON deck_submission FOR EACH STATEMENT EXECUTE FUNCTION lcb_pause()`);
  });

  afterAll(async () => {
    await database.rows(sql`DROP TRIGGER IF EXISTS lcb_pause ON deck_submission`);
    await database.rows(sql`DROP FUNCTION IF EXISTS lcb_pause()`);
    await Promise.all([watch.end(), ...sessions.map(({ client }) => client.end())]);
  });

  // One session's work, which goes on only when it is told to.
  class Session {
    private state: "new" | "paused" | "running" | "written" | "over" = "new";
    private commit!: () => void;
    private readonly allowed = new Promise<void>((resolve) => (this.commit = resolve));
    result: Promise<unknown> | undefined;

    constructor(
      private readonly number: number,
      private readonly work: (db: Db) => Promise<unknown>,
    ) {}

    // The second transaction of a sweep only looks, so it needs no turn.
    private db(): Db {
      let first = true;
      const { db } = sessions[this.number]!;
      const transaction = (work: (tx: Db) => Promise<unknown>) => {
        if (!first) return db.transaction(work as never);
        first = false;
        return db.transaction(async (tx) => {
          const result = await work(tx as unknown as Db);
          this.state = "written";
          await this.allowed;
          return result;
        });
      };
      return { transaction } as unknown as Db;
    }

    private async blocked() {
      const { pid } = sessions[this.number]!;
      const [row] = await watch<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_locks WHERE pid = ${pid} AND NOT granted`;
      return row!.n > 0;
    }

    // Goes on until the session waits for its next turn, or for the other session's row.
    async turn() {
      const key = PAUSE + this.number;
      if (this.state === "new") {
        await watch`SELECT pg_advisory_lock(${key})`;
        this.state = "running";
        this.result = this.work(this.db()).finally(() => (this.state = "over"));
        while (!(await this.blocked()));
        this.state = "paused";
      } else if (this.state === "paused") {
        this.state = "running";
        await watch`SELECT pg_advisory_unlock(${key})`;
        while (this.state === "running" && !(await this.blocked()));
      } else {
        this.commit();
        if (this.state === "written") await this.result;
      }
    }

    async finish() {
      while (this.state === "new" || this.state === "paused") await this.turn();
      this.commit();
      return this.result;
    }
  }

  // The orders in which two sessions take three turns each.
  const ORDERS = Array.from({ length: 64 }, (_, bits) =>
    Array.from({ length: 6 }, (__, k) => (bits >> k) & 1),
  ).filter((order) => order.reduce((sum, who) => sum + who, 0) === 3);

  async function run(order: number[], works: ((db: Db) => Promise<unknown>)[]) {
    const both = works.map((work, number) => new Session(number, work));
    for (const who of order) await both[who]!.turn();
    return Promise.all(both.map((session) => session.finish()));
  }

  const kinds = full ? KINDS : [undefined, KINDS[1], KINDS[3]];
  const claim = (id: string, recovery: boolean) => (db: Db) =>
    submissionAttempt(() => db, id, { recovery }).claim();
  const answer = (changed: boolean) => (changed ? "claimed" : "used");

  it("claims it as if one came after the other", { timeout: 300_000 }, async () => {
    let runs = 0;
    for (const kind of kinds)
      for (const pair of [
        [false, false],
        [false, true],
        [true, true],
      ] as const)
        for (const order of ORDERS) {
          if (!full && ++runs % 7 !== 0) continue;
          const id = await put(kind);
          const said = await run(
            order,
            pair.map((recovery) => claim(id, recovery)),
          );
          const left = await read(id);
          const oneByOne = [[0, 1] as const, [1, 0] as const].map(([first, second]) => {
            const [middle, one] = claimed(kind, pair[first]);
            const [row, two] = after(middle, `claim ${pair[second] ? "recovery" : "original"}`);
            const answers: string[] = [];
            answers[first] = answer(one);
            answers[second] = answer(two);
            return { said: answers, recovered: row!.recovered };
          });
          expect(oneByOne, JSON.stringify([kind, pair, order])).toContainEqual({
            said,
            recovered: left!.recovered,
          });
        }
  });

  it(
    "never sweeps one a claim took, and deletes none that isn't expired",
    { timeout: 300_000 },
    async () => {
      let runs = 0;
      for (const kind of kinds)
        for (const recovery of [false, true])
          for (const order of ORDERS) {
            if (!full && ++runs % 7 !== 0) continue;
            const id = await put(kind);
            const [said] = await run(order, [
              claim(id, recovery),
              (db) => sweepSubmissions(() => db),
            ]);
            const [row, changed] = claimed(kind, recovery);
            const label = JSON.stringify([kind, recovery, order]);
            expect(said, label).toBe(answer(changed));
            expect(await read(id), label).toMatchObject({ ...row, expired: false });
          }
    },
  );
});
