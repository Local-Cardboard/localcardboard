import { z } from "zod";
import hiddenTagFile from "../../data/hidden-tags.json";

// The shape of data/hidden-tags.json: the Scryfall tags switched off, as Scryfall asks
// of apps that use its tags, changed through a PR (decision 57). Each entry is a tag's
// ID, never its slug, which Scryfall can change, and a one-line reason:
//
//   [{ "id": "963f4924-4857-4831-9fd5-1f44f8f6e3fd", "reason": "vandalised on 2026-11-02" }]
//
// The search leaves out a hidden tag's own name and taggings, but not the tags under
// it (src/db/search/tags.ts). The file is bundled with the app, so a change reaches the
// site with the next deploy.

export const tagId = z.uuid("must be a Scryfall tag ID");

const hiddenTag = z.strictObject({
  id: tagId,
  reason: z
    .string()
    .trim()
    .min(1, "is required")
    .regex(/^[^\n\r]*$/, "must be one line"),
});

export type HiddenTag = z.infer<typeof hiddenTag>;

const hiddenTagList = z.array(hiddenTag).superRefine((tags, ctx) => {
  const seen = new Set<string>();
  tags.forEach((entry, index) => {
    if (seen.has(entry.id)) {
      ctx.addIssue({ code: "custom", message: "is listed twice", path: [index, "id"] });
    }
    seen.add(entry.id);
  });
});

// Throws one error listing every problem, each naming the entry it belongs to.
export function parseHiddenTagFile(data: unknown): HiddenTag[] {
  const result = hiddenTagList.safeParse(data);
  if (result.success) return result.data;

  const lines = result.error.issues.map((issue) => {
    const [index, ...field] = issue.path;
    if (typeof index !== "number") return issue.message;
    return `entry ${index + 1}: ${field.join(".") || "entry"} ${issue.message}`;
  });
  throw new Error(`the hidden tag file is invalid:\n${lines.join("\n")}`);
}

let cachedFileIds: string[] | undefined;

// The IDs data/hidden-tags.json hides, checked the first time they are asked for.
export function hiddenTagIds(): string[] {
  cachedFileIds ??= parseHiddenTagFile(hiddenTagFile).map((entry) => entry.id);
  return cachedFileIds;
}
