import { z } from "zod";
import landListFile from "../../data/land-lists.json";
import { searchWords } from "./search/words";

// The shape of data/land-lists.json: the land nicknames (is:fetchland, is:dual, …), each
// a list of card names, as Scryfall doesn't publish which cards belong (decision 64).
// Each list was first filled from the Scryfall cycle tag it names, and its count
// checked against Scryfall's when it was written (research note §2, "Land nicknames").
// A later list is one more entry; a list holds each card once, by its full name, and
// finds every printing of it (src/db/search/land-lists.ts):
//
//   [{ "nickname": "fetchland", "tag": "cycle-fetchland", "names": ["Arid Mesa", …] }]
//
// `nickname` is the is: word's own value as src/lib/search/words.ts lists it (not an
// alias: `bounceland`, not `karoo`), and `tag` is optional, for a list no tag filled.
// `npm run search -- --every-word` fails when a name matches no card in the full card
// database, which catches typos and renamed cards. The file is bundled with the app,
// so a change reaches the site with the next deploy.

const isWordValues = searchWords.is?.values ?? {};

const cardName = z
  .string()
  .regex(/\S/, "is required")
  .refine((name) => name === name.trim(), "has spaces around it")
  .regex(/^[^\n\r]*$/, "must be one line");

const landList = z.strictObject({
  nickname: z.string().refine((nickname) => Object.hasOwn(isWordValues, nickname), {
    error: (issue) => `"${String(issue.input)}" isn't an is: word`,
  }),
  tag: z
    .string()
    .regex(/^cycle-[a-z0-9-]+$/, "must be a Scryfall cycle tag's short name")
    .optional(),
  names: z
    .array(cardName)
    .min(1, "must list a card")
    .superRefine((names, ctx) => {
      names.forEach((name, index) => {
        if (names.indexOf(name) !== index) {
          ctx.addIssue({ code: "custom", message: "is listed twice", path: [index] });
        }
      });
    }),
});

export type LandList = z.infer<typeof landList>;

const landListFileShape = z.array(landList).superRefine((lists, ctx) => {
  const seen = new Set<string>();
  lists.forEach((list, index) => {
    if (seen.has(list.nickname)) {
      ctx.addIssue({ code: "custom", message: "is listed twice", path: [index, "nickname"] });
    }
    seen.add(list.nickname);
  });
});

// Where an issue is, in words: "list 2: name 3", "list 1: nickname".
function place(path: PropertyKey[]): string {
  const [list, field, name] = path;
  if (typeof list !== "number") return "";
  const where =
    field === "names" && typeof name === "number" ? `name ${name + 1}` : String(field ?? "list");
  return `list ${list + 1}: ${where} `;
}

// Throws one error listing every problem, each naming the list and name it belongs to.
export function parseLandListFile(data: unknown): LandList[] {
  const result = landListFileShape.safeParse(data);
  if (result.success) return result.data;

  const lines = result.error.issues.map((issue) => `${place(issue.path)}${issue.message}`);
  throw new Error(`the land list file is invalid:\n${lines.join("\n")}`);
}

let cachedLists: LandList[] | undefined;

// data/land-lists.json's lists, checked the first time they are asked for.
export function landLists(): LandList[] {
  cachedLists ??= parseLandListFile(landListFile);
  return cachedLists;
}
