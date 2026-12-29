import { readFileSync } from "node:fs";

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

const TYPES = new Set([
  "Bug",
  "Feature",
  "Improvement",
  "6de5a7a3-fb5a-4334-82e4-b02f08a741b5",
  "716646e1-c275-440b-969f-1cac5560bc78",
  "58daeebf-c179-484a-82b7-be93492227d0",
]);
const TESTING = new Set(["Needs testing", "b221c9e5-7b3b-4d06-b498-ce4e7c820569"]);
const TRIAGE = new Set(["triage", "Triage", "b909cdf1-b30b-47aa-ad31-e1c764eebe35"]);
const PRIVATE =
  /(?:\/(?:home|Users)\/[^/\s]+\/|[a-z]:\\Users\\[^\\\s]+\\|t3-thread:|(?:postgres(?:ql)?|https?):\/\/[^/\s]+:[^/\s]+@|(?:DATABASE_URL|LINEAR_API_KEY|MOXFIELD_USER_AGENT)\s*=\s*\S+)/i;
const CLOSE = /^(?:completed|done|cancelled|canceled|duplicate)$/i;

function decision(reason: string, choice: "ask" | "deny" = "deny") {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: choice,
      permissionDecisionReason: reason,
    },
  };
}

function values(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!value || typeof value !== "object") return [];
  return Object.values(value).flatMap(values);
}

function label(value: unknown): string {
  const { name, id } = fields(value);
  return typeof name === "string"
    ? name.replace(/^Type\s*›\s*/, "")
    : typeof id === "string"
      ? id
      : "";
}

const PR = /^mcp__t3[-_]code__pull_request_(create|update|respond|review|merge)$/;
const SUBJECT = /^[a-z]+\([a-z0-9]+(?:-[a-z0-9]+)*\)!?: \S/;
const ATTRIBUTION =
  /^> \[!NOTE\]\r?\n> 🤖 \*\*[^*\r\n]+ responding on behalf of [^*\r\n]+\*\*\r?\n\r?\n\S/;

function checkPullRequest(op: string, payload: Fields) {
  if (
    op === "merge" &&
    (payload.method !== "squash" || !/^[a-f0-9]{40}$/.test(String(payload.expectedHeadSha)))
  ) {
    return decision("Use squash and the full reviewed head SHA for a merge.");
  }
  if (op === "create" || op === "update") {
    if (
      (op === "create" || payload.title !== undefined) &&
      (typeof payload.title !== "string" ||
        !SUBJECT.test(payload.title) ||
        /[\r\n]/.test(payload.title))
    ) {
      return decision(
        "Use a scoped pull request title such as fix(api): preserve slashes in card names.",
      );
    }
    return null;
  }
  const comments = Array.isArray(payload.comments)
    ? payload.comments.map((item) => fields(item).body)
    : [];
  for (const body of [payload.body, ...comments]) {
    if (typeof body !== "string" || !body.trim()) continue;
    if (!ATTRIBUTION.test(body) || body.split(" responding on behalf of ").length !== 2) {
      return decision(
        "Start each agent reply with > [!NOTE] and > 🤖 **<model> responding on behalf of <user>** on separate lines, then a blank line. Confirm any requested verbatim exception.",
        "ask",
      );
    }
  }
  return null;
}

export function checkWrite(event: unknown) {
  const { tool_name: name, tool_input: input } = fields(event);
  if (typeof name !== "string") return null;
  const pr = PR.exec(name)?.[1];
  if (!pr && !name.startsWith("mcp__linear__")) return null;
  const op = name.slice("mcp__linear__".length);
  if (!pr && /^(?:List|Search|Retrieve|Describe|Get)/.test(op)) return null;
  const payload = fields(input);
  if (values(payload).some((value) => PRIVATE.test(value))) {
    return decision("Remove personal paths, private thread links and credentials before posting.");
  }
  if (pr) return checkPullRequest(pr, payload);
  const state = fields(payload.state);
  const status = typeof state.type === "string" ? state.type : label(state);
  if (op === "CreateIssue") {
    const project = fields(payload.project).id;
    if (typeof project !== "string" || !project.trim() || !TRIAGE.has(status))
      return decision("Choose one project and file the new issue in Triage.");
    const labels = Array.isArray(payload.labels) ? payload.labels.map(label) : [];
    if (labels.some((x) => TESTING.has(x)) || labels.filter((x) => TYPES.has(x)).length !== 1)
      return decision(
        "Choose one Type label (Bug, Feature or Improvement). Leave Needs testing off a new issue.",
      );
    if (payload.priority !== undefined) return decision("Leave the priority of a new issue unset.");
  }
  if (
    /^(?:Delete|Archive|Trash|Remove)/.test(op) ||
    (op === "UpdateIssue" &&
      (payload.priority !== undefined ||
        payload.parent !== undefined ||
        CLOSE.test(status) ||
        state.id !== undefined ||
        (Array.isArray(payload.issueRelations) &&
          payload.issueRelations.some((x) => "isDuplicateOf" in fields(x)))))
  ) {
    return decision(
      "Confirm this change with the maintainer. Closing or moving an issue can affect linked work.",
      "ask",
    );
  }
  return null;
}

if (import.meta.main) {
  try {
    const result = checkWrite(JSON.parse(readFileSync(0, "utf8")));
    if (result) console.log(JSON.stringify(result));
  } catch {
    console.error("Invalid collaboration hook input");
    process.exitCode = 2;
  }
}
