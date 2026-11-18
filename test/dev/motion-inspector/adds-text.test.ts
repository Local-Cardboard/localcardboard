import { describe, expect, it } from "vitest";
import { addsText } from "@/dev/motion-inspector/test-page/adds-text";

// The deck-search field on /motion-test shuffles the icon's cards on the same
// changes the search bar it was approved in did (a2d185f, SearchBar.tsx): by the
// input event's type, never by whether the text got longer.
describe("the deck-search field's addsText", () => {
  it("adds on typing, pasting, dropping and composing", () => {
    for (const type of [
      "insertText",
      "insertFromPaste",
      "insertFromDrop",
      "insertCompositionText",
      "insertReplacementText",
    ])
      expect(addsText("bolt", type), type).toBe(true);
  });

  it("adds when a letter is typed over a selection, though the text got shorter", () => {
    // "bolt" selected, then "b" typed: one insertText that leaves "b".
    expect(addsText("b", "insertText")).toBe(true);
  });

  it("doesn't add on backspace, delete, cut or a word deleted at once", () => {
    for (const type of [
      "deleteContentBackward",
      "deleteContentForward",
      "deleteByCut",
      "deleteWordBackward",
      "deleteSoftLineBackward",
    ])
      expect(addsText("bol", type), type).toBe(false);
  });

  it("doesn't add when the field ends up empty, however it was emptied", () => {
    expect(addsText("", "insertText")).toBe(false);
    expect(addsText("", undefined)).toBe(false);
  });

  it("counts a change with no input type as adding, as the search bar did", () => {
    expect(addsText("bolt", undefined)).toBe(true);
  });
});
