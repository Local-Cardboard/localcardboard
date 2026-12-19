import { z } from "zod";
import landListFile from "../../data/land-lists.json";
import { searchWords } from "./search/words";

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
  // The cycle tag records where the list started. Reviewed names decide membership.
  // Regenerating from current tags can add false matches. File edits don't advance
  // the search revision. Start fresh processes, rebuild the full snapshot and publish it.
  // A stock-only refresh copies the old card classifications.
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

function place(path: PropertyKey[]): string {
  const [list, field, name] = path;
  if (typeof list !== "number") return "";
  const where =
    field === "names" && typeof name === "number" ? `name ${name + 1}` : String(field ?? "list");
  return `list ${list + 1}: ${where} `;
}

export function parseLandListFile(data: unknown): LandList[] {
  const result = landListFileShape.safeParse(data);
  if (result.success) return result.data;

  const lines = result.error.issues.map((issue) => `${place(issue.path)}${issue.message}`);
  throw new Error(`the land list file is invalid:\n${lines.join("\n")}`);
}

let cachedLists: LandList[] | undefined;

export function landLists(): LandList[] {
  cachedLists ??= parseLandListFile(landListFile);
  return cachedLists;
}
