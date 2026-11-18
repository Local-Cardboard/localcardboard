/**
 * Whether a change to the deck-search field adds text, which shuffles the
 * icon's cards: typed, pasted, typed over a selection, or composed. Deleting
 * (backspace, delete, cut, a word or line at once) doesn't, and neither does
 * emptying the field (Ronny, Nov 13, 2026: holding backspace kept the cards
 * shuffling until the field was empty). The field's own input event says
 * which it was, as the search bar it was approved in read it: the length can't,
 * since typing over a selection makes the text shorter. A change with no input
 * type counts as adding.
 */
export function addsText(next: string, inputType: string | undefined): boolean {
  return next !== "" && !(inputType?.startsWith("delete") ?? false);
}
