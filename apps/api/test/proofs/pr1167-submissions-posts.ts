import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { vi } from "vitest";
import type { Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { DECK_LINK, moxfieldDeck } from "../moxfield-stand-in";
import { type Event, type Play, turns } from "./every-order";

// Posts to the real answerDeck, for everyOrder. Only Postgres and Moxfield's server are made up.
// `after` is what one statement does to one row, and pr1167-submissions-postgres.test.ts holds
// it to the real statements.

export type Statement = "claim original" | "claim recovery" | "free original" | "free recovery";

export interface Row {
  recovered: boolean;
}

/** The row after a statement, and whether the statement changed one. */
export function after(row: Row | undefined, statement: Statement): [Row | undefined, boolean] {
  switch (statement) {
    case "claim original":
      return row ? [row, false] : [{ recovered: false }, true];
    case "claim recovery":
      return row?.recovered ? [row, false] : [{ recovered: true }, true];
    case "free original":
      return row && !row.recovered ? [undefined, true] : [row, false];
    case "free recovery":
      return row ? [{ recovered: false }, true] : [row, false];
  }
}

export interface Post {
  id?: string;
  recovery?: true;
  process?: number;
  // The player's address, by default one of its own.
  client?: string;
  // The body, by default a list of one card.
  body?: string;
  // The body comes in later, or breaks off.
  slow?: true;
}

export interface Bounds {
  // How often each may happen in one order.
  leaves?: number;
  crashes?: number;
  lostReplies?: number;
  // How often the clock goes on to the next timer.
  waits?: number;
  // How often Moxfield's gate can say that links are paused.
  pauses?: number;
  // How often closing a read's slot in Postgres can fail. Without any, it always works.
  lostCloses?: number;
  // Whether a statement's reply is an event of its own, after the one that saves it. Only
  // another process or a commit that comes late can tell.
  lateReplies?: boolean;
  // How a check can end.
  ends?: readonly End[];
  // Places other players hold when the first post comes, and how many of them end.
  others?: number;
  othersEnd?: number;
  // Whether every post comes before anything else happens.
  together?: boolean;
  // How many statements one process has open at once: POOL_SIZES.claims.
  claimConnections?: number;
}

// A deck of one card that no printing has, and no shops.
const NO_CARD = {
  place: 0,
  card_key: null,
  printing_id: null,
  by_id: null,
  by_digital: null,
  shown_name: null,
  by_number: null,
  by_name: null,
  by_flavor_name: null,
  by_rebalanced_name: null,
};
const FOUND = {
  cards: JSON.stringify([NO_CARD]),
  stock: "[]",
  shops: "[]",
  arrivals: "[]",
};
type End = "ok" | "down";

export const LINK = JSON.stringify({ link: DECK_LINK });
const LIST = JSON.stringify({ list: "1 Shock" });
const READ = Buffer.from(
  JSON.stringify(moxfieldDeck([{ quantity: 1, name: "Shock", scryfallId: crypto.randomUUID() }])),
);

interface Reply {
  status: number;
  refusal?: string;
  // The post got the reply of another post's check.
  repeat: boolean;
}

export interface Sent extends Post {
  number: number;
  process: number;
  arrived: boolean;
  left: boolean;
  // Set by a claim's reply, and by a check it started.
  claimed: boolean;
  checks: number;
  reply?: Reply;
  leave: AbortController;
  upload?: ReadableStreamDefaultController<Uint8Array>;
}

interface Asked {
  post: Sent;
  turn: number;
  at: number;
}

interface Write extends Asked {
  statement: Statement;
  state: "sent" | "saved" | "answered";
  changed: boolean;
  answer: (rows: unknown[]) => void;
  fail: (error: Error) => void;
}

interface Check {
  post: Sent;
  end: (end: End) => void;
}

interface Read {
  site: number;
  end: (how: "deck" | "failed") => void;
}

interface Site {
  // What the process holds on globalThis, by the order of HELD.
  held: unknown[];
  // dbFor("claims") calls whose transaction hasn't begun.
  asked: Asked[];
  claims: Db;
  dead: boolean;
}

interface Held {
  entries: Map<string, { kind: "answering" | "answered"; ids: Map<string, unknown> }>;
  ids: Map<string, string>;
}

const CLAIM_LIMIT_MS = 1_000;
const HELD = ["deckSubmissions", "deckRequests", "moxfield"].map((name) =>
  Symbol.for(`localcardboard.${name}`),
);
const SWEEP = Symbol.for("localcardboard.deckSubmissionSweep");
const globals = globalThis as unknown as Record<symbol, unknown>;
const dialect = new PgDialect();

export const attempt = ({ id, recovery }: Post) =>
  id === undefined ? "no ID" : `${id}${recovery ? " recovery" : ""}`;

const realRequest = https.request;

/** Sends no request until `restoreMoxfield`: each waits for its play to end it. */
export function holdMoxfield(): void {
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
  https.request = ((_options: unknown, answer: (response: unknown) => void) => {
    const request = Object.assign(new EventEmitter(), {
      end() {},
      destroy: () => queueMicrotask(() => request.emit("close")),
    });
    reading.push((how) => {
      const headers = { "content-type": "application/json" };
      const statusCode = how === "deck" ? 200 : 500;
      const response = Object.assign(new EventEmitter(), { statusCode, headers, complete: true });
      answer(response);
      if (how === "failed") return;
      response.emit("data", READ);
      request.emit("close");
    });
    return request;
  }) as unknown as typeof https.request;
  syncBuiltinESMExports();
}

export function restoreMoxfield(): void {
  https.request = realRequest;
  syncBuiltinESMExports();
  vi.unstubAllEnvs();
}

// Requests sent since a play last looked.
const reading: Read["end"][] = [];

/** Ends each request a play hasn't taken. */
export const endReads = (how: "deck" | "failed") => {
  for (const end of reading.splice(0)) end(how);
};

/** Drops what the plays leave on globalThis. */
export function forgetSites(): void {
  vi.clearAllTimers();
  reading.length = 0;
  for (const key of [...HELD, SWEEP]) delete globals[key];
}

export class Posts implements Play {
  readonly table = new Map<string, Row & { original?: Sent; recovery?: Sent }>();
  readonly posts: Sent[];
  readonly checks: Check[] = [];
  readonly reads: Read[] = [];
  // How often a deck link was read.
  sent = 0;
  // Places other players still hold.
  othersLeft: number;
  // Laws a statement or a start broke as it ran.
  readonly broken: string[] = [];
  // IDs with a claim whose outcome the site never learned.
  readonly uncertain = new Set<string>();
  // IDs Postgres answered a claim on, whether it took one or found it used.
  readonly recorded = new Set<string>();
  // Posts whose row refused a copy of the same deck in the same process.
  private readonly refusers = new Set<Sent>();
  readonly sites: Site[] = [];
  private readonly writes: Write[] = [];
  private readonly left: Required<
    Pick<Bounds, "leaves" | "crashes" | "lostReplies" | "waits" | "pauses" | "lostCloses">
  >;
  private readonly slots: { site: number; claim: (slot: unknown) => void }[] = [];
  private readonly closing: { site: number; done: () => void; fail: (error: Error) => void }[] = [];
  private othersEnd: number;
  private asked = 0;
  private running = 0;

  constructor(
    posts: readonly Post[],
    private readonly bounds: Bounds = {},
  ) {
    forgetSites();
    // Sweeps are proved on their own. A timer already planned keeps the claims from planning one.
    globals[SWEEP] = true;
    const { leaves = 0, crashes = 0, lostReplies = 0, waits = 0, pauses = 0 } = bounds;
    const { lostCloses = 0 } = bounds;
    const { others = 0, othersEnd = others } = bounds;
    this.left = { leaves, crashes, lostReplies, waits, pauses, lostCloses };
    this.othersLeft = others;
    this.othersEnd = othersEnd;
    this.posts = posts.map((post, number) => ({
      ...post,
      number,
      process: post.process ?? 0,
      arrived: false,
      left: false,
      claimed: false,
      checks: 0,
      leave: new AbortController(),
    }));
    for (const { process } of this.posts) while (this.sites.length <= process) this.startSite();
    if (others > 0) {
      const line = new RequestLine(44, 200);
      for (let k = 0; k < others; k++) line.take(4);
      this.sites[0]!.held = [undefined, { line, byClient: new Map() }];
    }
  }

  held = (site: Site) => site.held[0] as Held | undefined;

  line = (site: Site) =>
    site.held[1] as
      | { line: { active: number; waiting: Set<unknown> }; byClient: Map<string, number> }
      | undefined;

  waiting = (post: Sent) => post.arrived && !post.reply && !this.sites[post.process]!.dead;

  // The posts of one attempt that share its claim.
  private copies = (post: Sent) =>
    this.posts.filter(
      (other) => attempt(other) === attempt(post) && other.process === post.process,
    );

  private startSite() {
    const number = this.sites.length;
    this.sites.push({ held: [], asked: [], claims: this.claimsPool(number), dead: false });
  }

  // The real gate in query.ts lets dbFor("claims") calls through in order, so a transaction
  // that begins belongs to the first call left.
  private claimsPool(number: number): Db {
    const transaction = (work: (tx: Db) => Promise<unknown>) => {
      const asked = this.sites[number]!.asked.shift()!;
      const execute = (query: SQL) => {
        const { sql: text, params } = dialect.sqlToQuery(query);
        if (text.startsWith("SELECT")) return Promise.resolve([]);
        const { id, recovery } = asked.post;
        if (!params.includes(id)) throw new Error("a statement of another post");
        const statement =
          `${text.startsWith("INSERT") ? "claim" : "free"} ${recovery ? "recovery" : "original"}` as const;
        return new Promise((answer, fail) => {
          this.writes.push({ ...asked, statement, state: "sent", changed: false, answer, fail });
        });
      };
      return work({ execute } as unknown as Db);
    };
    const options = { max: this.bounds.claimConnections ?? 1 };
    return { $client: { options }, transaction } as unknown as Db;
  }

  private dbFor(post: Sent, pool: "deck" | "moxfield" | "claims"): Db {
    if (pool === "moxfield") return this.pace(post);
    const site = this.sites[post.process]!;
    if (pool === "claims") {
      site.asked.push({ post, turn: ++this.asked, at: performance.now() });
      return site.claims;
    }
    this.start(post);
    const transaction = () =>
      new Promise((resolve, reject) => {
        const end = (how: End) => (how === "ok" ? resolve([FOUND]) : reject(new Error(how)));
        this.checks.push({ post, end });
      });
    return { transaction } as unknown as Db;
  }

  // The one row of moxfield_pace: a slot for the read, or a pause.
  private pace(post: Sent): Db {
    if (post.id !== undefined && !this.copies(post).some(({ claimed }) => claimed))
      this.broken.push("a link was read before its claim was confirmed");
    const transaction = () =>
      new Promise((claim) => this.slots.push({ site: post.process, claim }));
    const where = () =>
      this.bounds.lostCloses
        ? new Promise<void>((done, fail) => this.closing.push({ site: post.process, done, fail }))
        : Promise.resolve();
    const update = () => ({ set: () => ({ where }) });
    return { transaction, update } as unknown as Db;
  }

  private start(post: Sent) {
    post.checks++;
    if (post.checks > 1) this.broken.push("a post started two checks");
    if (post.id === undefined) return;
    if (!this.copies(post).some(({ claimed }) => claimed))
      this.broken.push("a check started before its claim was confirmed");
    const started = this.posts.filter((other) => attempt(other) === attempt(post) && other.checks);
    if (started.length > 1) this.broken.push("an attempt started two checks");
  }

  private arrive(post: Sent) {
    post.arrived = true;
    const text = post.body ?? LIST;
    const stream = () =>
      new ReadableStream<Uint8Array>({ start: (upload) => void (post.upload = upload) });
    const request = new Request("http://127.0.0.1/api/deck", {
      method: "POST",
      body: post.slow ? stream() : text,
      headers: {
        ...(post.id !== undefined && { "Deck-Submission-ID": post.id }),
        ...(post.recovery && { "Deck-Submission-Attempt": "recovery" }),
        "CF-Connecting-IP": post.client ?? `192.0.2.${post.number + 1}`,
      },
      signal: post.leave.signal,
      duplex: "half",
    } as RequestInit);
    answerDeck((pool) => this.dbFor(post, pool), request).then(
      async ({ response, repeat }) => {
        const { refusal } = (await response.json()) as { refusal?: string };
        post.reply = { status: response.status, refusal, repeat: repeat === true };
      },
      () => (post.reply = { status: 500, repeat: false }),
    );
  }

  events(): Event[] {
    const { left } = this;
    const events: Event[] = [];
    // `site` is the process the event reaches, or the last one for an event outside them.
    const add = (name: string, site: number, run: () => void) =>
      events.push({ name, run: () => this.within(site, run) });
    const spend = (what: keyof typeof left, run: () => void) => () => {
      left[what]--;
      run();
    };

    const gathering = this.bounds.together && this.posts.some(({ arrived }) => !arrived);
    // Posts that are alike come in their order. Swapping them changes nothing.
    const alike = new Set<string>();
    for (const post of this.posts) {
      const { number, process } = post;
      const kind = JSON.stringify([attempt(post), post.body, process, post.client, post.slow]);
      if (!post.arrived && !alike.has(kind)) {
        alike.add(kind);
        add(`${number} arrives`, process, () => this.arrive(post));
      }
      if (gathering || !this.waiting(post)) continue;
      const { upload } = post;
      if (upload) {
        const take = (how: () => void) => () => {
          post.upload = undefined;
          how();
        };
        const body = Buffer.from(post.body ?? LIST);
        const come = () => (upload.enqueue(body), upload.close());
        add(`${number}'s body comes`, process, take(come));
        add(
          `${number}'s body breaks off`,
          process,
          take(() => upload.error(new Error("left"))),
        );
      }
      if (!post.left && left.leaves > 0) {
        const leave = () => {
          post.left = true;
          post.leave.abort();
        };
        add(`${number} leaves`, process, spend("leaves", leave));
      }
    }
    if (gathering) return events;
    this.writes.forEach((write, number) => {
      const { process } = write.post;
      const { dead } = this.sites[process]!;
      const name = `${write.statement} ${number} (post ${write.post.number})`;
      if (write.state === "sent")
        add(`${name} is saved`, process, () => {
          this.save(write);
          if (!this.bounds.lateReplies) this.answer(write);
        });
      if (write.state === "answered" || dead) return;
      if (write.state === "saved") add(`${name} is answered`, process, () => this.answer(write));
      if (left.lostReplies > 0)
        add(
          `${name} is lost`,
          process,
          spend("lostReplies", () => this.lose(write)),
        );
    });
    this.checks.forEach((check, number) => {
      const { process } = check.post;
      if (this.sites[process]!.dead) return;
      for (const how of this.bounds.ends ?? (["ok", "down"] as const))
        add(`the check of ${check.post.number} ends ${how}`, process, () => {
          this.checks.splice(number, 1);
          check.end(how);
        });
    });
    this.slots.forEach(({ site, claim }, number) => {
      if (this.sites[site]!.dead) return;
      const answer = (slot: unknown) => () => {
        this.slots.splice(number, 1);
        claim(slot);
      };
      add("a link may be read", site, answer({ ok: true, lease: "lease" }));
      if (left.pauses > 0) {
        const paused = { ok: false, why: "paused", waitMs: 60_000 };
        add("links are paused", site, spend("pauses", answer(paused)));
      }
    });
    this.reads.forEach(({ site, end }, number) => {
      if (this.sites[site]!.dead) return;
      for (const how of ["deck", "failed"] as const)
        add(`a link's read ends: ${how}`, site, () => {
          this.reads.splice(number, 1);
          end(how);
        });
    });
    this.closing.forEach(({ site, done, fail }, number) => {
      if (this.sites[site]!.dead) return;
      const answer = (run: () => void) => () => {
        this.closing.splice(number, 1);
        run();
      };
      add("a read's end is stored", site, answer(done));
      if (left.lostCloses > 0)
        add(
          "storing a read's end fails",
          site,
          spend(
            "lostCloses",
            answer(() => fail(new Error("lost"))),
          ),
        );
    });
    if (this.othersEnd > 0)
      add("another player's check ends", 0, () => {
        this.othersEnd--;
        this.othersLeft--;
        const { line } = this.sites[0]!.held[1] as { line: RequestLine };
        line.release(4);
      });
    if (left.waits > 0 && vi.getTimerCount() > 0)
      add(
        "time passes",
        this.running,
        spend("waits", () => this.wait()),
      );
    if (left.crashes > 0)
      this.sites.forEach((site, number) => {
        const busy = this.posts.some((post) => post.process === number && this.waiting(post));
        if (busy)
          add(
            `process ${number} dies`,
            number,
            spend("crashes", () => this.die(number)),
          );
      });
    return events;
  }

  private save(write: Write) {
    const { post, statement, turn } = write;
    const id = post.id!;
    const row = this.table.get(id);
    const [next, changed] = after(row, statement);
    write.state = "saved";
    write.changed = changed;
    const held = statement === "free original" ? row?.original : row?.recovery;
    if (statement.startsWith("free") && changed && held !== post)
      this.broken.push("a post gave back a claim that isn't its own");
    if (statement.startsWith("claim") && !changed) {
      const behind = (other: Write) =>
        other.state === "sent" &&
        other.statement.startsWith("free") &&
        other.turn < turn &&
        other.post.id === id &&
        other.post.process === post.process;
      if (this.writes.some(behind)) this.broken.push("a claim overtook one being given back");
      const holder = statement === "claim original" ? row?.original : row?.recovery;
      if (holder && holder !== post && holder.process === post.process && holder.body === post.body)
        this.refusers.add(holder);
    }
    if (statement.startsWith("free") && changed && this.refusers.has(post))
      this.broken.push("a copy was refused for a claim that was then given back");
    if (statement.startsWith("free") && changed && this.copies(post).some(({ checks }) => checks))
      this.broken.push("a claim was given back after its check started");
    if (statement.startsWith("free") && changed && post.body === LINK && this.sent > 0)
      this.broken.push("a claim was given back after its link was read");
    if (!changed) return;
    if (!next) this.table.delete(id);
    else {
      const original = statement === "claim original" ? post : row?.original;
      const recovery = statement === "claim recovery" ? post : undefined;
      this.table.set(id, { ...next, original, recovery });
    }
  }

  private answer(write: Write) {
    write.state = "answered";
    if (write.statement.startsWith("claim")) this.recorded.add(write.post.id!);
    if (write.changed && write.statement.startsWith("claim")) write.post.claimed = true;
    write.answer(write.changed ? [1] : []);
  }

  private lose(write: Write) {
    this.uncertain.add(write.post.id!);
    // Saved or not, the site can't tell.
    write.state = "answered";
    write.fail(Object.assign(new Error("lost"), { code: "CONNECTION_CLOSED" }));
  }

  private wait() {
    vi.advanceTimersToNextTimer();
    const late = ({ at }: Asked) => performance.now() >= at + CLAIM_LIMIT_MS;
    for (const site of this.sites) site.asked = site.asked.filter((asked) => !late(asked));
    for (const write of this.writes)
      if (write.state !== "answered" && late(write)) this.uncertain.add(write.post.id!);
  }

  // Its posts get no reply, and later ones reach a new process that remembers nothing. A
  // statement already sent can still be saved.
  private die(number: number) {
    this.sites[number]!.dead = true;
    for (const { post, state } of this.writes)
      if (post.process === number && (state !== "answered" || post.claimed))
        this.uncertain.add(post.id!);
    const next = this.sites.length;
    this.startSite();
    for (const post of this.posts)
      if (post.process === number && !post.arrived) post.process = next;
  }

  private within(site: number, run: () => void) {
    HELD.forEach((key, k) => (globals[key] = this.sites[site]!.held[k]));
    this.running = site;
    run();
  }

  async settle(): Promise<void> {
    await turns();
    for (const end of reading.splice(0)) {
      this.sent++;
      this.reads.push({ site: this.running, end });
    }
    this.sites[this.running]!.held = HELD.map((key) => globals[key]);
  }
}
