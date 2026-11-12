// A doc PR changes only Markdown files; any other PR is a ticket PR (spec #311,
// "A doc PR"). A doc PR needs no review of ours. A PR that changes no file at all
// counts as a ticket PR, so nothing is waved through on an empty list.
export function isDocPr(changedFiles: string[]): boolean {
  return changedFiles.length > 0 && changedFiles.every((file) => /\.md$/i.test(file));
}
