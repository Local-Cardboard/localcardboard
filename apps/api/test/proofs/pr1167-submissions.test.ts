import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { waitOnSetTimeout } from "./deck-explore";
import { everyOrder } from "./every-order";
import {
  type Bounds,
  forgetSites,
  holdMoxfield,
  LINK,
  attempt,
  type Post,
  Posts,
  restoreMoxfield,
  type Sent,
} from "./pr1167-submissions-posts";

// Claim: in every order of a deck submission's posts, claims, checks and departures, one attempt
// starts one check or one Moxfield read, only after its claim is confirmed. No post gives back
// another's claim, every connected player is answered, and every place in line comes back (#1167).
//
// Bounds: up to four posts, with the events each case allows. LCB_PROOFS=full plays more of them.
// Runs answerDeck (lib/deck/deck-endpoint.ts), answerOnce (same-submission.ts), submissionAttempt
// (submission-claims.ts), RequestLine (db/request-line.ts), callMoxfield (lib/moxfield/gate.ts)
// and the pool gate in db/query.ts.

const full = process.env.LCB_PROOFS === "full";

const X = "11111111-1111-4111-8111-111111111111";
const Y = "22222222-2222-4222-8222-222222222222";
const original: Post = { id: X };
const recovery: Post = { id: X, recovery: true };
const another: Post = { id: Y };
const plain: Post = {};
const otherDeck: Post = { id: X, body: '{"list":"1 Opt"}' };
const link: Post = { id: X, body: LINK };
const byOnePlayer = (post: Post): Post => ({ ...post, client: "192.0.2.100" });
const elsewhere = (post: Post): Post => ({ ...post, process: 1 });
const slow = (post: Post): Post => ({ ...post, slow: true });

let restoreWaits: () => void;

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  restoreWaits = waitOnSetTimeout();
  holdMoxfield();
  // Counts each player's checks, which the live site leaves off.
  vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
});

afterEach(() => {
  forgetSites();
  vi.restoreAllMocks();
});

afterAll(() => {
  restoreWaits();
  restoreMoxfield();
  vi.useRealTimers();
});

// A post started work, or shared the end of another post's.
const served = ({ checks, reply }: Sent) =>
  checks > 0 ||
  (reply !== undefined &&
    (reply.status === 500 || (reply.repeat && reply.refusal !== "already-submitted")));

// Where an ID must never be used up for nothing. Of two copies in two processes, one can be
// refused for a claim that the other then gives back.
interface Kinds {
  // One process, which stays up.
  together: boolean;
  // No attempt has a copy.
  single: boolean;
}

function brokenLaws(play: Posts, over: boolean, { together, single }: Kinds): string[] {
  const broken = [...play.broken];
  for (const post of play.posts) {
    const { reply } = post;
    if (over && !reply && play.waiting(post)) broken.push("a connected player got no reply");
    const stopped = reply?.refusal === "aborted" || reply?.refusal === "left";
    if (stopped && !post.left && !post.cutOff)
      broken.push("a connected player was told the check stopped");
    // The line can answer busy before reading the body. A stopped upload means the player left.
    if (post.cutOff && reply?.refusal === "aborted")
      broken.push("a cut-off upload was reported as aborted instead of left");
    if (together && reply?.refusal === "already-submitted" && !startedOrClosed(play, post))
      broken.push("an ID was refused though nothing started under it");
    if (reply?.repeat && post.id !== undefined && !play.recorded.has(post.id))
      broken.push("an ID shared an answer before it was recorded");
  }
  if (over && (together || single))
    for (const [id, { original: first, recovery: second }] of play.table) {
      const holder = second ?? first;
      // A recovery that gave its claim back leaves the original attempt closed.
      if (!holder) continue;
      const same = play.posts.filter((post) => attempt(post) === attempt(holder));
      if (!play.uncertain.has(id) && play.sent === 0 && !same.some(served))
        broken.push("an ID stays used though nothing started under it");
    }
  if (play.sent > 1) broken.push("a link was read twice");
  for (const site of play.sites) {
    const held = play.held(site);
    if (held) {
      const listed = [...held.entries].flatMap(([key, { ids }]) =>
        [...ids.keys()].map((id) => id + key),
      );
      const indexed = [...held.ids].map(([id, key]) => id + key);
      if (listed.sort().join() !== indexed.sort().join())
        broken.push("the index of IDs disagrees with the entries");
      const answering = [...held.entries.values()].some(({ kind }) => kind === "answering");
      if (over && !site.dead && answering) broken.push("an entry never ended");
    }
    const line = play.line(site);
    if (!line) continue;
    const { active, waiting } = line.line;
    if (active > 4 || active < play.othersLeft) broken.push("the count of places is wrong");
    if (waiting.size > 0 && active < 4) broken.push("a player waits while a place is free");
    if ([...line.byClient.values()].some((count) => count < 1 || count > 2))
      broken.push("a client's count is wrong");
    if (over && !site.dead && (active !== play.othersLeft || waiting.size + line.byClient.size > 0))
      broken.push("a place or a client's count never came back");
  }
  return broken;
}

// A recovery closes the original attempt too, even one that then gives its claim back.
function startedOrClosed(play: Posts, { id, recovery: recovers }: Sent): boolean {
  const same = play.posts.filter((post) => post.id === id);
  const closed = !recovers && same.some((post) => post.recovery && post.claimed);
  return play.uncertain.has(id!) || closed || play.sent > 0 || same.some(served);
}

// `more` is what a full run allows on top.
type Case = [name: string, posts: Post[], bounds: Bounds, more?: Bounds];

async function playAll([, posts, quick, more]: Case): Promise<number> {
  const bounds = { ...quick, ...(full && more) };
  vi.spyOn(console, "error").mockImplementation(() => {});
  const ids = posts.filter(({ id }) => id !== undefined);
  const single = !bounds.crashes && new Set(ids.map(attempt)).size === ids.length;
  const together = !bounds.crashes && posts.every(({ process }) => !process);
  return everyOrder(
    () => new Posts(posts, bounds),
    (play, steps, over) => {
      const broken = brokenLaws(play, over, { together, single });
      if (broken.length > 0) expect(broken, steps.join("\n")).toEqual([]);
    },
  );
}

const short: Case[] = [
  ["one post", [original], { leaves: 1, lostReplies: 1, waits: 3, lateReplies: true }],
  ["two copies", [original, original], { leaves: 2, lostReplies: 1 }, { waits: 1 }],
  [
    "an original and its recovery",
    [original, recovery],
    { leaves: 1, lostReplies: 1 },
    { leaves: 2 },
  ],
  ["an ID that joins another's check", [original, plain], { waits: 1 }, { leaves: 2 }],
  [
    "two IDs for one deck",
    [original, another],
    { leaves: 2, ends: ["down"] },
    { lostReplies: 1, ends: ["ok", "down"] },
  ],
  [
    "two copies and a second ID, all sent at once",
    [another, original, original],
    { leaves: 2, together: true, ends: ["down"] },
  ],
  [
    "two copies that join another player's check",
    [original, original, plain],
    { leaves: 1, ends: ["down"] },
  ],
  ["two decks under one ID", [original, otherDeck], { leaves: 1, waits: 1 }, { leaves: 2 }],
  [
    "copies on two sites, one of which dies",
    [original, elsewhere(original)],
    { leaves: 0, crashes: 1, lateReplies: true, ends: ["down"] },
  ],
  [
    "three decks of one player",
    [original, plain, { body: '{"list":"2 Opt"}' }].map((post, k) =>
      byOnePlayer({ body: `{"list":"${k + 1} Shock"}`, ...post }),
    ),
    { ends: ["down"] },
  ],
  ["a full line", [slow(original)], { others: 4, othersEnd: 1, waits: 4, leaves: 1 }],
  [
    "a full line and two decks of one player",
    [byOnePlayer(slow(original)), byOnePlayer(slow({ body: '{"list":"2 Opt"}' }))],
    { others: 4, othersEnd: 1, ends: ["down"] },
    { ends: ["ok", "down"] },
  ],
  ["a link", [link], { leaves: 1, waits: 1, pauses: 1, lostReplies: 1, lostCloses: 1 }],
];
const long: Case[] = [
  [
    "three decks of one player, who leaves one",
    [original, plain, { body: '{"list":"2 Opt"}' }].map((post, k) =>
      byOnePlayer({ body: `{"list":"${k + 1} Shock"}`, ...post }),
    ),
    { leaves: 1, ends: ["down"] },
  ],
  ["three copies", [original, original, original], { leaves: 3, waits: 2, lostReplies: 1 }],
  [
    "two copies and a recovery",
    [original, original, recovery],
    { leaves: 2, waits: 1, lostReplies: 1 },
  ],
  [
    "an original and two recoveries",
    [original, recovery, recovery],
    { leaves: 2, waits: 1, lostReplies: 1 },
  ],
  ["two copies and another player's check", [original, original, plain], { leaves: 3, waits: 1 }],
  ["two copies and a second ID", [original, original, another], { leaves: 3, waits: 0 }],
  [
    "an original, its recovery and another player's check",
    [original, recovery, plain],
    { leaves: 2, waits: 1 },
  ],
  [
    "two decks under one ID and another player's check",
    [original, otherDeck, { ...plain, body: otherDeck.body! }],
    { leaves: 2, waits: 1 },
  ],
  [
    "two copies, a recovery and another player's check",
    [original, original, recovery, plain],
    { leaves: 2, ends: ["down"] },
  ],
  ["two copies and two recoveries", [original, original, recovery, recovery], { leaves: 1 }],
  [
    "copies on two sites that die at any time",
    [original, elsewhere(original)],
    { leaves: 2, waits: 1, crashes: 1, lostReplies: 1, lateReplies: true },
  ],
  [
    "an original and its recovery on each of two sites",
    [original, recovery, elsewhere(original), elsewhere(recovery)],
    { crashes: 0, lateReplies: true, ends: ["down"] },
  ],
  [
    "recoveries on two sites, one of which dies",
    [original, recovery, elsewhere(recovery)],
    { crashes: 1, lateReplies: true, ends: ["down"] },
  ],
  ["two copies of a link", [link, link], { leaves: 2, waits: 1, pauses: 1 }],
  [
    "copies of a link on two sites, one of which dies",
    [link, elsewhere(link)],
    { leaves: 1, crashes: 1, pauses: 1, lateReplies: true, ends: ["down"] },
  ],
  [
    "a full line with another player in it",
    [slow(original), slow(plain)],
    { others: 4, othersEnd: 1, waits: 2, leaves: 1 },
  ],
  [
    "a full line with two copies in it",
    [slow(original), slow(original)],
    { others: 3, othersEnd: 1, waits: 2, leaves: 1 },
  ],
];

describe("a deck submission, whatever order its events come in", () => {
  it("keeps an unrelated retry from adding a time step to a replay", async () => {
    const play = new Posts([original], { others: 1, waits: 1 });
    play
      .events()
      .find(({ name }) => name === "another player's check ends")!
      .run();
    // A lookup from an earlier test can schedule its retry on this test's clock.
    const lookup = setImmediate(() => setTimeout(() => {}, 40));
    try {
      await play.settle();
      expect(play.events().map(({ name }) => name)).toEqual(["0 arrives"]);
    } finally {
      clearImmediate(lookup);
    }
  });

  it.each(short)("holds for %s", async (...given) => {
    expect(await playAll(given)).toBeGreaterThan(40);
  });

  it.runIf(full).each(long)("holds for %s", { timeout: 600_000 }, async (...given) => {
    expect(await playAll(given)).toBeGreaterThan(1_000);
  });

  it("needs the one connection of the claims pool", async () => {
    // With two, a claim can overtake the one that a copy which left gives back.
    const given: Case = ["", [another, original, original], { leaves: 2, claimConnections: 2 }];
    await expect(playAll(given)).rejects.toMatchObject({
      actual: expect.arrayContaining(["a claim overtook one being given back"]) as unknown,
    });
  });
});
