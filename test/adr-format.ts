// The format guide names the sections and leaves their Markdown styling to the author.
export function adrSection(line: string): string | undefined {
  const heading = /^#{2,6}[ \t]+(.+?)(?:[ \t]+#+)?\s*$/.exec(line);
  const label = /^(\*\*|__)(.+?)\1:?\s*$/.exec(line);
  const name = (heading?.[1] ?? label?.[2])?.replace(/:$/, "").toLowerCase();
  return name === "considered options" || name === "consequences" ? name : undefined;
}

const FENCED_BLOCK = /^ *```[\s\S]*?^ *```/gm;
const BLOCK_MARKER = /^(?:#{1,6} |[-*+] |\d+[.)] |>|\||```)/m;

export function hasAdrLayout(text: string): boolean {
  const [title = "", decision = "", ...rest] = text
    .trimEnd()
    .split(/\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*/);
  if (!/^# \S[^\n]*$/.test(title) || !decision.trim() || BLOCK_MARKER.test(decision)) return false;
  if (!rest.length) return true;

  const lines = rest.join("\n\n").replace(FENCED_BLOCK, "").split("\n");
  if (!adrSection(lines[0]!)) return false;
  const seen = new Set<string>();
  for (const line of lines) {
    const section = adrSection(line);
    if (section) {
      if (seen.has(section)) return false;
      seen.add(section);
    } else if (/^#{1,2}\s/.test(line)) return false;
  }
  return true;
}
