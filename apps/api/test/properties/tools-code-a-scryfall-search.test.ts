import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type ListedSearch, runOursOnly, runSideBySide } from "@/db/search/side-by-side";
import { createHttpClient } from "@/lib/http-client";
import { inPaper, searchScryfall, type SearchAnswer } from "@/lib/scryfall/search";
import { displayOptionsOf } from "@/lib/search/display-options";
import { readAnyLength, readSyntax, unclosedOf, unpairedBracket } from "@/lib/search/reader";
import { runs } from "./runs";

// What the commands that compare our search with Scryfall's send, and how they read the
// answers. No request leaves the machine: every answer comes from a fetch of the test's own.

const REFUSAL_PAGE = "<html><head><title>Bad Request</title></head><body>400</body></html>";

interface Sent {
  body: string;
  status: number;
  type: string | undefined;
}

async function ask({ body, status, type }: Sent): Promise<SearchAnswer> {
  const client = createHttpClient({
    fetch: async () => {
      const response = new Response(body, { status });
      if (type === undefined) response.headers.delete("content-type");
      else response.headers.set("content-type", type);
      return response;
    },
    sleep: async () => {
      throw new Error("the search was sent again");
    },
  });
  return searchScryfall(client, "t:squirrel");
}

const JSON_TYPES = ["application/json", "application/json; charset=utf-8"];

describe("Scryfall's answer to a search", () => {
  const text = fc.oneof(
    { arbitrary: fc.string({ maxLength: 20 }), weight: 2 },
    {
      arbitrary: fc.constantFrom(
        "<title>Bad Request</title>",
        "<html>",
        'Unknown keyword "<title>Bad Request".',
        "All of your terms were ignored.",
        REFUSAL_PAGE,
      ),
      weight: 3,
    },
  );
  // What the answer holds for its warnings, and how they are read.
  type Warnings = { sent: { warnings?: string[] | null }; read: string[] };
  const warnings = fc.oneof(
    fc.constantFrom<Warnings>({ sent: {}, read: [] }, { sent: { warnings: null }, read: [] }),
    fc
      .array(text, { maxLength: 3 })
      .map((list): Warnings => ({ sent: { warnings: list }, read: list })),
  );
  const card = fc.record({ id: fc.uuid(), name: text, n: fc.nat(999) }).map(({ id, name, n }) => ({
    sent: {
      object: "card",
      id,
      name,
      set: "lea",
      collector_number: String(n),
      released_at: "1993-08-05",
      lang: "en",
    },
    read: {
      name,
      printing: {
        scryfallId: id,
        setCode: "lea",
        collectorNumber: String(n),
        releasedAt: "1993-08-05",
        lang: "en",
      },
    },
  }));
  const error = fc
    .record({ status: fc.constantFrom(400, 404), details: text, warnings })
    .map(({ status, details, warnings }) => ({
      status,
      sent: { object: "error", code: "bad_request", status, details, ...warnings.sent },
      read: {
        total: 0,
        warnings: warnings.read,
        cards: [],
        details,
        ...(status === 400 && { refused: true }),
      },
    }));
  const list = fc
    .record({
      total: fc.nat(100_000),
      more: fc.constantFrom({}, { has_more: true }, { has_more: false }),
      cards: fc.array(card, { maxLength: 3 }),
      warnings,
    })
    .map(({ total, more, cards, warnings }) => ({
      status: 200,
      sent: {
        object: "list",
        total_cards: total,
        ...more,
        ...warnings.sent,
        data: cards.map(({ sent }) => sent),
      },
      read: {
        total,
        warnings: warnings.read,
        cards: cards.map(({ read }) => read),
        ...("has_more" in more && more.has_more && { hasMore: true }),
      },
    }));

  // #99: a refusal whose warnings are null threw. #635: a JSON refusal whose details
  // quoted the page's title was read as the page, and lost its details.
  it("in JSON is read from its fields, with no warnings where they are null or missing, whatever the texts hold (#99, #635)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof({ arbitrary: error, weight: 2 }, { arbitrary: list, weight: 1 }),
        fc.constantFrom(...JSON_TYPES),
        async ({ status, sent, read }, type) => {
          expect(await ask({ body: JSON.stringify(sent), status, type })).toEqual(read);
        },
      ),
      runs(200),
    );
  });

  // #583: the page was read as JSON and threw a SyntaxError. #635: a page with another
  // title still did.
  it("with status 400 and no JSON is a plain refusal, whatever the page holds (#583, #635)", async () => {
    const body = fc.oneof(
      fc.constant(REFUSAL_PAGE),
      text.map((title) => `<html><head><title>${title}</title></head></html>`),
      fc.constant(""),
      text,
      fc.oneof(error, list).map(({ sent }) => JSON.stringify(sent)),
    );
    const type = fc.constantFrom(undefined, "text/html", "text/html; charset=utf-8", "text/plain");
    await fc.assert(
      fc.asyncProperty(body, type, async (body, type) => {
        expect(await ask({ body, status: 400, type })).toEqual({
          total: 0,
          warnings: [],
          cards: [],
          details: "Bad Request",
          refused: true,
        });
      }),
      { ...runs(100), examples: [[REFUSAL_PAGE, "text/html"]] },
    );
  });
});

// Search texts, from pieces that open and close brackets, quotes and patterns.
const MARKS = ["(", ")", "(", ")", "-(", '"', "“", "'", "/"];
const TERMS = [
  "t:legendary",
  "bolt",
  "-c:r",
  "or",
  "o:/draw (a|two)/",
  'o:"(a) b"',
  "pow>3",
  "!shock",
];
const pieces = (more: string[], marks = 2) =>
  fc
    .array(
      fc.tuple(
        fc.oneof(
          { arbitrary: fc.constantFrom(...TERMS, ...more), weight: 3 },
          { arbitrary: fc.constantFrom(...MARKS), weight: marks },
        ),
        fc.constantFrom(" ", " ", ""),
      ),
      { maxLength: 7 },
    )
    .map((parts) => parts.flat().join("").trim());

type Syntax = NonNullable<ReturnType<typeof readSyntax>["root"]>;

// What a reading means, as text: brackets that change nothing don't show.
function meaning(part: Syntax): string {
  const minus = part.negated ? "not " : "";
  if (part.type === "term") {
    const { word, comparison, form, value, exact } = part;
    return `${minus}${word}${comparison}${form}<${value}>${exact ? "!" : ""}`;
  }
  const parts = members(part, part.join).map(meaning);
  if (parts.length === 1 && !part.negated) return parts[0]!;
  return `${minus}${part.join}(${parts.join(", ")})`;
}

// A group's parts, with a group inside it that joins them the same way opened up.
function members(part: Syntax, join: "and" | "or"): Syntax[] {
  if (part.type === "term") return [part];
  return part.parts.flatMap((child) =>
    child.type === "group" && !child.negated && (child.join === join || child.parts.length === 1)
      ? members(child, join)
      : [child],
  );
}

const paperOnly = (root: Syntax): Syntax => ({
  type: "group",
  join: "and",
  parts: [root, readSyntax("game:paper").root!],
  negated: false,
  span: { start: 0, end: 0 },
});

describe("a search sent to Scryfall in paper", () => {
  // LOC-183: `)t:legendary(` was put in brackets, which paired its own, so Scryfall
  // answered a search it refuses as typed.
  it("has unpaired brackets exactly when the search as typed has, and of the same kind (LOC-183)", () => {
    fc.assert(
      fc.property(pieces(["game:paper", "game=arena"]), (query) => {
        // Not with a " left open. Our reader runs it on to the end of the text. Scryfall reads
        // it as part of its word and still pairs the bracket after it (research note §2,
        // "Quote marks" and "Brackets that don't pair"), so our reading of what is sent isn't
        // Scryfall's.
        fc.pre(unclosedOf(query) !== '"');
        expect(unpairedBracket(readSyntax(inPaper(query)))).toBe(
          unpairedBracket(readSyntax(query)),
        );
      }),
      {
        ...runs(500),
        examples: [[")t:legendary("], [")"], ["("], ["))(("], ['"(" ('], ["o:/(/"]],
      },
    );
  });

  // Closing it would make a phrase of what Scryfall reads as words.
  it('keeps a " left open as typed, which Scryfall reads as part of its word', () => {
    expect(inPaper('"lightning bolt')).toBe('("lightning bolt) game:paper');
  });

  // #46: a search was sent for every game, so Scryfall counted digital cards too.
  it("means the search and game:paper, unless the search names a game of its own (#46)", () => {
    const own = fc.constantFrom(
      "game:arena",
      "-game:mtgo",
      "(game=paper)",
      "GAME:arena",
      "-(game:mtgo)",
    );
    let paired = 0;
    fc.assert(
      fc.property(
        pieces(["endgame:x", "games", "gamer:x"], 1),
        fc.option(own, { freq: 3 }),
        (text, game) => {
          const query = game ? `${text} ${game}`.trim() : text;
          const { root, unclosed } = readSyntax(query);
          fc.pre(unclosed !== '"');
          if (game) {
            expect(inPaper(query)).toBe(query);
          } else if (root && !unpairedBracket(readSyntax(query))) {
            paired += 1;
            expect(meaning(readSyntax(inPaper(query)).root!)).toBe(meaning(paperOnly(root)));
          } else {
            expect(inPaper(query)).toContain("game:paper");
          }
        },
      ),
      {
        ...runs(300),
        examples: [
          ["t:squirrel", null],
          ["t:squirrel or c:g", null],
          ["-t:elf", null],
        ],
      },
    );
    expect(paired).toBeGreaterThan(20);
  });
});

describe("a listed search with our own words added", () => {
  const listed = fc.record({
    query: pieces(["unique:art", "include:extras", "order:cmc"]).filter((query) => query !== ""),
    unique: fc.constantFrom(undefined, "cards", "art", "prints"),
    includeExtras: fc.boolean(),
  });

  // The text one of the comparisons sends our own search.
  async function sentBy(run: (ours: (text: string) => Promise<never>) => Promise<void>) {
    let sent = "";
    const stop = new Error("the text is all this test needs");
    const ours = async (text: string) => {
      sent = text;
      throw stop;
    };
    await expect(run(ours)).rejects.toBe(stop);
    return sent;
  }

  // LOC-183: `(t:goblin` became `(t:goblin include:unstocked`, refused for a display option
  // in brackets and not for its open bracket.
  it("keeps the words out of its brackets and quotes, and is refused for its own brackets alone (LOC-183)", async () => {
    let open = 0;
    await fc.assert(
      fc.asyncProperty(listed, async (search) => {
        const { query, unique, includeExtras } = search;
        const list = [{ label: "listed", ...search } as ListedSearch];
        const scryfall = () => Promise.reject(new Error("asked Scryfall"));
        const text = await sentBy((ours) => runOursOnly(list, ours, () => {}));
        expect(await sentBy((ours) => runSideBySide(list, { ours, scryfall }, () => {}))).toBe(
          text,
        );

        const typed = readAnyLength(query);
        const read = readAnyLength(text);
        if (typed.unclosed) open += 1;
        const added = [
          "include:plain<unstocked>",
          ...(includeExtras ? ["include:plain<extras>"] : []),
          ...(unique ? [`unique:plain<${unique}>`] : []),
        ];
        const terms = (reading: typeof read) => reading.terms.map(meaning);
        expect(terms(read).toSorted()).toEqual([...terms(typed), ...added].toSorted());

        const options = displayOptionsOf(read);
        expect(options.unstockedShown).toBe(true);
        if (includeExtras) expect(options.extrasShown).toBe(true);
        expect(options.bracketed.length).toBe(displayOptionsOf(typed).bracketed.length);
        expect(unpairedBracket(read)).toBe(unpairedBracket(typed));
      }),
      {
        ...runs(300),
        examples: [
          [{ query: "(t:goblin", unique: undefined, includeExtras: false }],
          [{ query: '"goblin', unique: "art", includeExtras: true }],
        ],
      },
    );
    expect(open).toBeGreaterThan(50);
  });
});
