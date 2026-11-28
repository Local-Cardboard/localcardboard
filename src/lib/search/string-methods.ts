// String methods called through String.prototype, for the search text code's hot paths.
// Written `text.charCodeAt(i)`, a call looks the method up on the string, and V8 keeps
// that lookup by the string's kind: joined from two, cut from another, one or two bytes a
// character. The search text proof reads texts of every kind, so V8 stopped keeping it,
// and a character code took about 8 times as long to read as one read here, where the
// method comes from String.prototype, which V8 knows doesn't change. The proof's
// --part 1/10 on one worker went from 5.28 s to 4.41 s (measured Nov 28, 2026).

// `text.charCodeAt(i)`.
export function codeAt(text: string, i: number): number {
  return String.prototype.charCodeAt.call(text, i);
}

// `text.slice(start, end)`.
export function sliceOf(text: string, start: number, end?: number): string {
  return String.prototype.slice.call(text, start, end);
}

// `text.indexOf(search, from)`.
export function indexIn(text: string, search: string, from?: number): number {
  return String.prototype.indexOf.call(text, search, from);
}

// `text.startsWith(search, from)`.
export function startsWithOf(text: string, search: string, from?: number): boolean {
  return String.prototype.startsWith.call(text, search, from);
}

// `text.endsWith(search)`.
export function endsWithOf(text: string, search: string): boolean {
  return String.prototype.endsWith.call(text, search);
}
