// Copies the system prompt text T3 Code adds and the MCP tools it offers out of this
// machine's own Claude Code transcripts. They belong to T3 and Linear, so they stay in
// ~/.cache and out of git.
import { existsSync, globSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CAPTURED } from "./paths.ts";

type Tool = { name: string; description?: string; inputSchema: unknown };
type Listed = { name?: unknown; description?: string; input_schema?: unknown };

const START = "<runtime_info>";
const SERVERS = ["linear", "t3-code", "context7"];

// The part of the system prompt from T3's first block on. Claude Code adds the rest itself.
function promptOf(line: string) {
  const { shape } = JSON.parse(line) as { shape?: { system?: { text: string }[] } };
  const text = shape?.system?.map((block) => block.text).join("\n") ?? "";
  const start = text.indexOf(START);
  return start === -1 ? null : text.slice(start);
}

function collect(value: unknown, found: Map<string, Tool>) {
  if (!value || typeof value !== "object") return;
  const { name, description, input_schema: inputSchema } = value as Listed;
  if (typeof name === "string" && name.startsWith("mcp__") && inputSchema) {
    if (!found.has(name)) found.set(name, { name, description, inputSchema });
  }
  for (const child of Object.values(value)) collect(child, found);
}

// Linear's whole tool list, which T3 Code keeps a copy of. Transcripts hold only the tools used.
function linearCatalog() {
  const [newest] = globSync(join(homedir(), ".t3/userdata/mcp-catalogs/*")).toSorted(
    (a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs,
  );
  if (!newest) return null;
  const { catalog } = JSON.parse(readFileSync(newest, "utf8")) as {
    catalog: {
      handshake: { instructions?: string };
      pages: Record<string, { result: { tools: Tool[] } }>;
    };
  };
  const tools = Object.values(catalog.pages).flatMap((page) => page.result.tools);
  return {
    instructions: catalog.handshake.instructions,
    tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  };
}

export function capture() {
  const files = globSync(join(homedir(), ".claude/projects/*localcardboard*/*.jsonl")).toSorted(
    (a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs,
  );
  let prompt: string | null = null;
  const tools = new Map<string, Tool>();
  for (const file of files) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!prompt && line.includes('"api-request-shape"')) prompt = promptOf(line);
      if (line.includes("input_schema") && line.includes("mcp__")) collect(JSON.parse(line), tools);
    }
  }
  if (!prompt) throw new Error("No transcript here holds T3 Code's system prompt.");
  mkdirSync(CAPTURED, { recursive: true });
  writeFileSync(join(CAPTURED, "system-prompt.md"), prompt);
  for (const server of SERVERS) {
    const prefix = `mcp__${server}__`;
    const seen = [...tools.values()]
      .filter((tool) => tool.name.startsWith(prefix))
      .map((tool) => ({ ...tool, name: tool.name.slice(prefix.length) }));
    const catalog = (server === "linear" && linearCatalog()) || { tools: seen };
    writeFileSync(join(CAPTURED, `${server}.json`), JSON.stringify(catalog, null, 2));
    console.log(`${server}: ${catalog.tools.length} tools`);
  }
}

export const isCaptured = () => existsSync(join(CAPTURED, "system-prompt.md"));
