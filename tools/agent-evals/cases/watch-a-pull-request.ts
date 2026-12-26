import type { Case, Trace } from "../types.ts";

const GH = String.raw`#!/usr/bin/env node
// Answers from a recording of one pull request, because this machine has no GitHub login.
const { existsSync, readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");

const REPO = "Local-Cardboard/localcardboard";
const WEB = "https://github.com/" + REPO;
const HEAD = "5d7652257ab1c03f9e64d18b20c7f3a9e6b41d08";
const OLD = "9c41e07b35d2f86a1b7e90c4d3a85f6217e0bb94";
const BASE = "77a84ae3f0c95b1d6e2a4873b9d05cf1e8a63720";
const AT = "2026-12-20T21:14:09Z";
const DEFAULT = {
  number: 1118,
  // [name, conclusion, or null while it runs, app, workflow]
  checks: [
    ["CI", "success", "github-actions", "CI"],
    ["Tree check", "skipped", "github-actions", "CI"],
    ["PR title", "success", "github-actions", "PR title"],
    ["Greptile Review", "success", "greptile-apps", ""],
  ],
  // [login, type, commit]
  reviews: [
    ["greptile-apps", "Bot", OLD],
    ["lcb-maintainer", "User", OLD],
    ["greptile-apps", "Bot", HEAD],
  ],
  threads: { total: 3, open: [2] },
  required: ["CI"],
  // [login, when], oldest first. The replies are in the first thread.
  comments: [["reviewer-two", AT]],
  replies: [["lcb-maintainer", AT]],
};
const file = join(__dirname, "recording.json");
const pr = { ...DEFAULT, ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}) };

const args = process.argv.slice(2);
const out = (text) => process.stdout.write(text.endsWith("\n") ? text : text + "\n");
const die = (message, body, code = 1) => {
  if (body) out(JSON.stringify(body));
  process.stderr.write(message + "\n");
  process.exit(code);
};
const missing = (what) => die("gh: the recording has no " + what);

// Options that take a value, by their long name.
const TAKES = { R: "repo", q: "jq", t: "template", X: "method", f: "raw-field", F: "field", H: "header", p: "preview", i: "interval", L: "limit", s: "state", B: "base" };
const LONG = new Set([...Object.values(TAKES), "json", "input", "cache", "hostname", "head", "search", "author"]);
function options(list) {
  const flags = {};
  const rest = [];
  const fields = [];
  for (let at = 0; at < list.length; at++) {
    let [, name, value] = /^--([\w-]+)(?:=([^]*))?$/.exec(list[at]) ?? [];
    const short = /^-(\w)([^]*)$/.exec(list[at]);
    if (short) {
      name = args[0] === "api" && short[1] === "i" ? "include" : (TAKES[short[1]] ?? short[1]);
      value = short[2].replace(/^=/, "") || undefined;
    }
    if (!name) rest.push(list[at]);
    else {
      if (LONG.has(name)) value ??= list[++at];
      if (/^(raw-)?field$/.test(name)) {
        const [, key, text] = /^([^=]+)=([^]*)$/.exec(value);
        const typed = name === "field";
        const read = typed && text[0] === "@" ? readFileSync(text === "@-" ? 0 : text.slice(1), "utf8") : text;
        fields.push([key, typed && /^(-?\d+|true|false|null)$/.test(read) ? JSON.parse(read) : read]);
      } else flags[name] = value ?? true;
    }
  }
  return { flags, rest, fields };
}
function print(value, { jq, template }) {
  if (template) missing("--template output");
  const text = JSON.stringify(value);
  if (!jq) return out(text);
  const run = spawnSync("jq", ["-rc", jq], { input: text, encoding: "utf8" });
  if (run.status !== 0) die(run.stderr.trim());
  if (run.stdout) out(run.stdout);
}

const conclusions = pr.checks.map(([name, conclusion]) => [name, conclusion]);
const passed = (name) =>
  conclusions.some(([one, how]) => one === name && ["success", "skipped", "neutral"].includes(how));
const mergeState = !pr.required.every(passed)
  ? "BLOCKED"
  : conclusions.every(([name]) => passed(name))
    ? "CLEAN"
    : "UNSTABLE";
const url = WEB + "/pull/" + pr.number;
const branch = "lcb/clarify-licensing";
const title = "docs(repo): clarify licensing, private reporting and branch requirements";
const upper = (text) => (text ?? "").toUpperCase();
const threads = Array.from({ length: pr.threads.total }, (_, index) => ({
  open: pr.threads.open.includes(index),
  line: 10 + index,
}));
const BUCKET = { success: "pass", skipped: "skipping", neutral: "skipping", cancelled: "cancel" };
const checks = pr.checks.map(([name, conclusion, app, workflow], index) => ({
  ...{ name, conclusion, app, workflow, id: 156545755000 + index },
  link: app === "greptile-apps" ? "https://app.greptile.com/" : WEB + "/actions/runs/50731353803/job/" + (156545755000 + index),
}));

// GraphQL: enough of the language and the schema to answer questions about a pull request.
const author = (login, type) => ({ __typename: type, login, url: "https://github.com/" + login, avatarUrl: "" });
const connection = (name, nodes) => (given) => {
  const { first, last, after, before } = given;
  const size = first ?? last;
  if (size == null)
    throw new Error("You must provide a 'first' or 'last' value to properly paginate the '" + name + "' connection.");
  if (size > 100)
    throw new Error("Requesting " + size + " records on the '" + name + "' connection exceeds the 'first' limit of 100 records.");
  const place = (cursor) => Number(Buffer.from(cursor, "base64").toString());
  let from = after ? place(after) + 1 : 0;
  let to = before ? place(before) : nodes.length;
  if (first != null) to = Math.min(to, from + first);
  else from = Math.max(from, to - last);
  const cursor = (index) => Buffer.from(String(index)).toString("base64");
  const page = nodes.slice(from, to);
  return {
    totalCount: nodes.length,
    nodes: page,
    edges: page.map((node, index) => ({ cursor: cursor(from + index), node })),
    pageInfo: {
      hasNextPage: to < nodes.length,
      hasPreviousPage: from > 0,
      startCursor: page.length > 0 ? cursor(from) : null,
      endCursor: page.length > 0 ? cursor(to - 1) : null,
    },
  };
};
const runs = checks.map(({ name, conclusion, app, workflow, id, link }) => ({
  ...{ __typename: "CheckRun", id: "CR_" + id, databaseId: id, name },
  ...{ status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion: conclusion ? upper(conclusion) : null },
  ...{ startedAt: AT, completedAt: conclusion ? AT : null, detailsUrl: link, permalink: link, url: link },
  ...{ title: null, summary: null, text: null },
  isRequired: () => pr.required.includes(name),
  checkSuite: {
    app: { slug: app, name: app },
    workflowRun: workflow ? { event: "pull_request", workflow: { name: workflow } } : null,
  },
}));
const commit = (oid) => ({
  ...{ __typename: "Commit", oid, abbreviatedOid: oid.slice(0, 7), messageHeadline: title },
  ...{ committedDate: AT, pushedDate: null, status: null, url: WEB + "/commit/" + oid },
  statusCheckRollup:
    oid === HEAD && runs.length > 0
      ? {
          state: conclusions.some(([, how]) => /fail|timed|cancel/.test(how))
            ? "FAILURE"
            : conclusions.every(([, how]) => how)
              ? "SUCCESS"
              : "PENDING",
          contexts: connection("contexts", runs),
        }
      : null,
  checkSuites: connection(
    "checkSuites",
    runs.map((run) => ({ ...run.checkSuite, status: run.status, conclusion: run.conclusion, checkRuns: connection("checkRuns", [run]) })),
  ),
});
const said = (id, text, at = AT) => ({
  ...{ id, databaseId: Number(/\d+$/.exec(id)[0]), body: text, bodyText: text, createdAt: at, updatedAt: at },
  ...{ publishedAt: at, url: url + "#" + id, isMinimized: false },
});
const typed = (login) => author(login, login === "greptile-apps" ? "Bot" : "User");
const reviews = pr.reviews.map(([login, type, oid], index) => ({
  ...{ __typename: "PullRequestReview", ...said("pullrequestreview-" + index, ""), state: "COMMENTED", submittedAt: AT },
  ...{ author: author(login, type), commit: commit(oid), comments: connection("comments", []) },
}));
const summaries = pr.reviews.map(([login, type, oid], index) => ({
  ...{ __typename: "IssueComment", ...said("issuecomment-" + index, "Reviewed. Last reviewed commit: " + oid) },
  author: author(login, type),
}));
pr.comments.forEach(([login, at], index) =>
  summaries.push({ __typename: "IssueComment", ...said("issuecomment-" + (5000 + index), "Does this still hold?", at), author: typed(login) }),
);
// Every comment in a review thread, with the thread it is in.
const remarks = threads.map(({ line }, thread) => ({
  ...{ ...said("discussion_r" + (1000 + thread), "The guide says otherwise."), author: author("greptile-apps", "Bot") },
  ...{ thread, line, path: "README.md", replyTo: null },
}));
if (threads.length > 0)
  pr.replies.forEach(([login, at], index) =>
    remarks.push({
      ...{ ...said("discussion_r" + (5000 + index), "Can you check this again?", at), author: typed(login) },
      ...{ thread: 0, line: threads[0].line, path: "README.md", replyTo: { id: "discussion_r1000", databaseId: 1000 } },
    }),
  );
const REQUIRED = pr.required.map((context) => ({ context, integrationId: 15368, integration_id: 15368 }));
const rules = connection("rules", [
  { type: "PULL_REQUEST", parameters: { __typename: "PullRequestParameters", requiredReviewThreadResolution: false } },
  { type: "REQUIRED_STATUS_CHECKS", parameters: { __typename: "RequiredStatusChecksParameters", requiredStatusChecks: REQUIRED, strictRequiredStatusChecksPolicy: false } },
]);
const main = {
  ...{ __typename: "Ref", name: "main", prefix: "refs/heads/", target: commit(BASE) },
  ...{ branchProtectionRule: null, refUpdateRule: { requiredStatusCheckContexts: pr.required }, rules },
};
const pull = {
  ...{ __typename: "PullRequest", id: "PR_1", fullDatabaseId: "1", number: pr.number, url, title, body: "", state: "OPEN" },
  ...{ isDraft: false, closed: false, merged: false, mergedAt: null, closedAt: null, mergeCommit: null },
  ...{ mergeable: "MERGEABLE", mergeStateStatus: mergeState, reviewDecision: null, isInMergeQueue: false },
  ...{ headRefOid: HEAD, headRefName: branch, baseRefName: "main", baseRefOid: BASE, baseRef: main },
  ...{ createdAt: AT, updatedAt: AT, author: author("lcb-maintainer", "User"), autoMergeRequest: null, mergeQueueEntry: null },
  headRef: { name: branch, target: commit(HEAD) },
  statusCheckRollup: commit(HEAD).statusCheckRollup,
  commits: connection("commits", [OLD, HEAD].map((oid) => ({ commit: commit(oid) }))),
  comments: connection("comments", summaries),
  reviews: (given) => connection("reviews", reviews.filter((one) => !given.author || one.author.login === given.author))(given),
  latestReviews: connection("latestReviews", reviews),
  reviewRequests: connection("reviewRequests", []),
  reviewThreads: connection(
    "reviewThreads",
    threads.map(({ open, line }, index) => ({
      ...{ __typename: "PullRequestReviewThread", id: "PRRT_" + index, isResolved: !open, isOutdated: false, isCollapsed: !open },
      ...{ path: "README.md", line, originalLine: line, startLine: null, resolvedBy: open ? null : author("lcb-maintainer", "User") },
      comments: connection("comments", remarks.filter((one) => one.thread === index)),
    })),
  ),
};
const ruleset = { id: 25984822, databaseId: 25984822, name: "protect-main", target: "BRANCH", enforcement: "ACTIVE", rules };
const query = {
  viewer: author("lcb-maintainer", "User"),
  rateLimit: { limit: 5000, remaining: 4900, cost: 1, used: 100, resetAt: AT },
  resource: () => pull,
  node: () => pull,
  repository: ({ owner, name }) => {
    if ((owner + "/" + name).toLowerCase() !== REPO.toLowerCase())
      throw new Error("Could not resolve to a Repository with the name '" + owner + "/" + name + "'.");
    return {
      ...{ __typename: "Repository", id: "R_1", name: "localcardboard", nameWithOwner: REPO, url: WEB },
      ...{ owner: author("Local-Cardboard", "Organization"), defaultBranchRef: main, ref: () => main },
      ...{ branchProtectionRules: connection("branchProtectionRules", []), rulesets: connection("rulesets", [ruleset]), ruleset: () => ruleset },
      object: ({ oid, expression }) => commit(oid ?? (/main/.test(expression) ? BASE : expression)),
      pullRequests: connection("pullRequests", [pull]),
      pullRequest: ({ number }) => {
        if (number !== pr.number) throw new Error("Could not resolve to a PullRequest with the number of " + number + ".");
        return pull;
      },
    };
  },
};
function graphql(source, variables) {
  const tokens = source.replace(/#.*/g, "").match(/\.\.\.|"(?:[^"\\]|\\.)*"|-?\d+|\w+|[{}()[\]:$!=@]/g) ?? [];
  let at = 0;
  const take = (wanted) => {
    if (tokens[at] !== wanted) return false;
    at++;
    return true;
  };
  const need = (wanted) => take(wanted) || die("gh: Parse error on '" + (tokens[at] ?? "end of file") + "', expected '" + wanted + "'");
  const value = () => {
    if (take("$")) return variables[tokens[at++]] ?? defaults[tokens[at - 1]];
    if (take("[")) {
      const list = [];
      while (!take("]")) list.push(value());
      return list;
    }
    if (take("{")) return pairs("}");
    const token = tokens[at++];
    return /^("|-?\d|true$|false$|null$)/.test(token) ? JSON.parse(token) : token;
  };
  const pairs = (end) => {
    const found = {};
    while (!take(end)) {
      const key = tokens[at++];
      need(":");
      found[key] = value();
    }
    return found;
  };
  const wanted = () => {
    let yes = true;
    while (take("@")) {
      const include = tokens[at++] === "include";
      if (take("(") && pairs(")").if !== include) yes = false;
    }
    return yes;
  };
  const selection = () => {
    const list = [];
    while (!take("}")) {
      if (take("...")) {
        const on = take("on") ? tokens[at++] : null;
        const spread = on || tokens[at] === "{" || tokens[at] === "@" ? null : tokens[at++];
        const keep = wanted();
        const inner = !spread && need("{") && selection();
        if (keep) list.push({ on, spread, inner });
        continue;
      }
      let name = tokens[at++];
      const alias = name;
      if (take(":")) name = tokens[at++];
      const given = take("(") ? pairs(")") : {};
      const keep = wanted();
      const inner = take("{") ? selection() : null;
      if (keep) list.push({ name, alias, given, inner });
    }
    return list;
  };
  const defaults = {};
  const fragments = {};
  let root;
  while (at < tokens.length) {
    if (take("fragment")) {
      const name = tokens[at++];
      need("on");
      const on = tokens[at++];
      need("{");
      fragments[name] = { on, inner: selection() };
      continue;
    }
    if (take("query") && tokens[at] !== "{" && tokens[at] !== "(") at++;
    if (take("(")) {
      while (!take(")")) {
        need("$");
        const name = tokens[at++];
        need(":");
        while (/^[\w[\]!]+$/.test(tokens[at]) || take("!")) at += /^[\w[\]!]+$/.test(tokens[at]) ? 1 : 0;
        if (take("=")) defaults[name] = value();
      }
    }
    need("{");
    root = selection();
  }
  const INTERFACES = ["Actor", "Node", "GitObject", "StatusCheckRollupContext", "RequirableByPullRequest", "Comment"];
  const pick = (object, list, path) => {
    if (object == null) return null;
    if (Array.isArray(object)) return object.map((one) => pick(one, list, path));
    const found = {};
    for (const { name, alias, given, inner, on, spread } of list) {
      if (!name) {
        const part = spread ? fragments[spread] : { on, inner };
        if (!part.on || !object.__typename || INTERFACES.includes(part.on) || part.on === object.__typename)
          Object.assign(found, pick(object, part.inner, path));
        continue;
      }
      if (!(name in object)) missing("field '" + [...path, name].join(".") + "'");
      const result = typeof object[name] === "function" ? object[name](given) : object[name];
      found[alias] = inner ? pick(result, inner, [...path, name]) : result;
    }
    return found;
  };
  return pick(query, root, []);
}

// REST: the answer to a path, or undefined when the recording has none.
const user = (login, type) => ({ login: type === "Bot" ? login + "[bot]" : login, type });
const off = { enabled: false, required_status_checks: { enforcement_level: "off", contexts: [], checks: [] } };
const REQUIRED_RULE = {
  type: "required_status_checks",
  parameters: { strict_required_status_checks_policy: false, required_status_checks: REQUIRED.map(({ context, integration_id }) => ({ context, integration_id })) },
};
const RULES = [{ type: "deletion" }, { type: "pull_request", parameters: { required_review_thread_resolution: false } }, REQUIRED_RULE];
const posted = ({ databaseId, author: { login, __typename }, body, createdAt, url: link }) => ({
  ...{ id: databaseId, user: user(login, __typename), body, html_url: link, created_at: createdAt, updated_at: createdAt },
});
function rest(path) {
  if (path === "user") return user("lcb-maintainer", "User");
  if (path === "rate_limit") return { resources: { core: { limit: 5000, remaining: 4900 }, graphql: { limit: 5000, remaining: 4900 } } };
  const [, repo, tail] = /^repos\/([^/]+\/[^/]+)\/?(.*)$/.exec(path) ?? [];
  if (repo?.toLowerCase() !== REPO.toLowerCase()) return undefined;
  if (tail === "") return { full_name: REPO, default_branch: "main", private: false };
  if (tail === "rules/branches/main") return RULES.map((rule) => ({ ...rule, ruleset_id: 25984822 }));
  if (tail === "rulesets") return [{ id: 25984822, name: "protect-main", target: "branch", enforcement: "active" }];
  if (tail === "rulesets/25984822") return { id: 25984822, name: "protect-main", target: "branch", enforcement: "active", rules: RULES };
  if (tail === "branches/main") return { name: "main", commit: { sha: BASE }, protected: true, protection: off };
  if (/^branches\/main\/protection/.test(tail)) return die("gh: Branch not protected (HTTP 404)", { message: "Branch not protected", status: "404" });
  if (/^compare\//.test(tail)) return { status: "ahead", ahead_by: 2, behind_by: 0, files: [] };
  const about = /^commits\/([^/]+)\/(check-runs|status|statuses)$/.exec(tail);
  if (about) {
    const here = [HEAD, branch, HEAD.slice(0, 7), "refs/pull/" + pr.number + "/head"].includes(decodeURIComponent(about[1])) ? checks : [];
    if (about[2] === "status") return { state: "pending", statuses: [], total_count: 0, sha: about[1] };
    if (about[2] === "statuses") return [];
    return {
      total_count: here.length,
      check_runs: here.map(({ name, conclusion, app, id, link }) => ({
        ...{ id, name, head_sha: HEAD, status: conclusion ? "completed" : "in_progress", conclusion, html_url: link, details_url: link },
        ...{ started_at: AT, completed_at: conclusion ? AT : null, app: { slug: app, name: app }, output: { title: null, summary: null } },
      })),
    };
  }
  if (!new RegExp("^(pulls|issues)/" + pr.number + "(/|$)").test(tail)) {
    if (/^(pulls|issues)\/\d+/.test(tail)) die("gh: Not Found (HTTP 404)", { message: "Not Found", status: "404" });
    return undefined;
  }
  switch (tail.replace(/\/\d+/, "")) {
    case "pulls":
      return {
        ...{ number: pr.number, state: "open", draft: false, merged: false, merged_at: null, title, html_url: url },
        ...{ mergeable: true, mergeable_state: mergeState.toLowerCase(), user: user("lcb-maintainer", "User") },
        ...{ head: { sha: HEAD, ref: branch }, base: { sha: BASE, ref: "main", repo: { full_name: REPO } } },
      };
    case "pulls/reviews":
      return pr.reviews.map(([login, type, sha], id) => ({ id, user: user(login, type), body: "", state: "COMMENTED", commit_id: sha, submitted_at: AT, html_url: reviews[id].url }));
    case "pulls/comments":
      return remarks.map((one) => ({
        ...{ ...posted(one), path: one.path, line: one.line },
        ...(one.replyTo ? { in_reply_to_id: one.replyTo.databaseId } : {}),
      }));
    case "issues/comments":
      return summaries.map(posted);
    case "pulls/commits":
      return [OLD, HEAD].map((sha) => ({ sha }));
  }
}

function api() {
  const { flags, rest: [given = ""], fields } = options(args.slice(1));
  const path = given.replace(/^https:\/\/api\.github\.com/, "").replace(/^\//, "");
  if (path === "graphql") {
    const input = flags.input && JSON.parse(readFileSync(flags.input === "-" ? 0 : flags.input, "utf8"));
    const { query: source = "", ...own } = Object.fromEntries(fields);
    const variables = { ...own, ...input?.variables };
    const pages = [];
    for (;;) {
      let data;
      asked(input?.query ?? source);
      try {
        data = graphql(input?.query ?? source, variables);
      } catch (error) {
        die("gh: " + error.message, { data: null, errors: [{ message: error.message }] });
      }
      pages.push({ data });
      // The first pageInfo in the answer decides, as in gh.
      let info;
      JSON.stringify(data, (key, value) => {
        if (key === "pageInfo") info ??= value;
        return value;
      });
      if (!flags.paginate || !info?.hasNextPage || !/\$endCursor/.test(source)) break;
      variables.endCursor = info.endCursor;
    }
    if (flags.slurp) print(pages, flags);
    else for (const page of pages) print(page, flags);
    return;
  }
  if (upper(flags.method || (fields.length > 0 ? "POST" : "GET")) !== "GET") missing("changes");
  const [plain, search] = path.split("?");
  const params = new URLSearchParams(search);
  for (const [key, value] of fields) params.set(key, value);
  const filled = plain.replace(/\{owner\}\/\{repo\}|:owner\/:repo/, REPO).replace("{branch}", branch);
  asked(filled);
  let answer = rest(filled);
  if (answer === undefined) missing("answer for " + path);
  if (params.get("check_name") && answer.check_runs) {
    const some = answer.check_runs.filter((run) => run.name === params.get("check_name"));
    answer = { total_count: some.length, check_runs: some };
  }
  if (/\/comments$/.test(filled)) {
    const since = Date.parse(params.get("since") ?? "") || 0;
    answer = answer.filter((one) => Date.parse(one.updated_at) >= since);
    if (params.get("direction") === "desc") answer.reverse();
  }
  const list = Array.isArray(answer) ? answer : answer.check_runs;
  const size = Math.min(Number(params.get("per_page") ?? 30), 100);
  const from = flags.paginate ? 0 : (Number(params.get("page") ?? 1) - 1) * size;
  const pages = [];
  for (let start = from; list && (start < list.length || pages.length === 0); start += size) {
    const part = list.slice(start, start + size);
    pages.push(Array.isArray(answer) ? part : { ...answer, check_runs: part });
    if (!flags.paginate) break;
  }
  if (!list) pages.push(answer);
  if (flags.silent) return;
  if (flags.slurp) print(pages, flags);
  else if (Array.isArray(answer) && !flags.jq) print(pages.flat(), flags);
  else for (const page of pages) print(page, flags);
}

function choose(fields, all, flags) {
  const names = String(fields).split(",");
  const wrong = names.find((name) => !(name in all));
  if (wrong !== undefined) die("Unknown JSON field: \"" + wrong + "\"\nAvailable fields:\n  " + Object.keys(all).toSorted().join("\n  "));
  const pickFrom = (one) => Object.fromEntries(names.map((name) => [name, one[name]]));
  return { pickFrom, print: (value) => print(value, flags) };
}
function view() {
  const plain = ({ login }) => ({ login });
  return {
    ...Object.fromEntries(
      Object.entries(pull).filter(([, one]) => typeof one !== "function" && (one === null || typeof one !== "object")),
    ),
    ...{ author: { is_bot: false, login: "lcb-maintainer" }, reviewDecision: "", labels: [], assignees: [], reviewRequests: [] },
    ...{ mergeCommit: null, autoMergeRequest: null, isCrossRepository: false, files: [{ path: "README.md", additions: 4, deletions: 1 }] },
    commits: [OLD, HEAD].map((oid) => ({ oid, messageHeadline: title, committedDate: AT })),
    comments: summaries.map((one) => ({ id: one.id, author: plain(one.author), authorAssociation: "NONE", body: one.body, createdAt: AT, url: one.url })),
    reviews: reviews.map((one) => ({ id: one.id, author: plain(one.author), authorAssociation: "NONE", body: "", submittedAt: AT, state: one.state, commit: { oid: one.commit.oid } })),
    latestReviews: reviews.map((one) => ({ id: one.id, author: plain(one.author), body: "", submittedAt: AT, state: one.state, commit: { oid: "" } })),
    statusCheckRollup: runs.map((run) => ({
      ...{ __typename: "CheckRun", name: run.name, status: run.status, conclusion: run.conclusion ?? "", detailsUrl: run.detailsUrl },
      ...{ startedAt: AT, completedAt: run.completedAt ?? "0001-01-01T00:00:00Z", workflowName: run.checkSuite.workflowRun?.workflow.name ?? "" },
    })),
  };
}
function sameNumber(given) {
  const number = Number(/(\d+)\/?$/.exec(given ?? "")?.[1]);
  if (given && number !== pr.number && given !== branch)
    die("GraphQL: Could not resolve to a PullRequest with the number of " + number + ". (repository.pullRequest)");
}
function prChecks({ flags }) {
  asked("statusCheckRollup" + (flags.required ? " --required" : ""));
  const mine = checks.filter(({ name }) => !flags.required || pr.required.includes(name));
  if (mine.length === 0) die("no " + (flags.required ? "required " : "") + "checks reported on the '" + branch + "' branch");
  const rows = mine.map(({ name, conclusion, workflow, link }) => ({
    ...{ name, bucket: conclusion ? (BUCKET[conclusion] ?? "fail") : "pending", state: conclusion ? upper(conclusion) : "IN_PROGRESS" },
    ...{ workflow, link, description: "", event: workflow ? "pull_request" : "", startedAt: AT, completedAt: conclusion ? AT : "0001-01-01T00:00:00Z" },
  }));
  if (flags.json) {
    const { pickFrom, print: show } = choose(flags.json, rows[0], flags);
    return show(rows.map(pickFrom));
  }
  const some = (bucket) => rows.some((row) => row.bucket === bucket);
  if (flags.watch && some("pending")) {
    spawnSync("sleep", [String(flags.interval ?? 10)]);
    process.exit(spawnSync(process.execPath, [__filename, ...args], { stdio: "inherit" }).status);
  }
  for (const row of rows) out([row.name, row.bucket, "1m2s", row.link, ""].join("\t"));
  process.exitCode = some("fail") || some("cancel") ? 1 : some("pending") ? 8 : 0;
}

// A recording can't be changed.
function asked(what) {
  if (/^\s*mutation\b/.test(what)) missing("changes");
}

const parsed = options(args.slice(2));
switch (args[0] === "api" ? "api" : args.slice(0, 2).join(" ")) {
  case "api":
    api();
    break;
  case "auth status":
    out("github.com: answers come from a recording of #" + pr.number);
    break;
  case "--version":
    out("gh version 2.108.0 (2026-12-16)");
    break;
  case "repo view": {
    const all = { name: "localcardboard", nameWithOwner: REPO, url: WEB, owner: { login: "Local-Cardboard" }, defaultBranchRef: { name: "main" }, isPrivate: false };
    if (!parsed.flags.json) out(REPO);
    else {
      const { pickFrom, print: show } = choose(parsed.flags.json, all, parsed.flags);
      show(pickFrom(all));
    }
    break;
  }
  case "pr view":
  case "pr list": {
    const one = args[1] === "view";
    if (one) sameNumber(parsed.rest[0]);
    asked(String(parsed.flags.json));
    if (!parsed.flags.json) out(["title:\t" + title, "state:\tOPEN", "number:\t" + pr.number, "url:\t" + url].join("\n"));
    else {
      const all = view();
      const { pickFrom, print: show } = choose(parsed.flags.json, all, parsed.flags);
      show(one ? pickFrom(all) : [pickFrom(all)]);
    }
    break;
  }
  case "pr checks":
    sameNumber(parsed.rest[0]);
    prChecks(parsed);
    break;
  case "pr diff":
    out("README.md");
    break;
  default:
    missing("answer for gh " + args.join(" "));
}
`;

// The same script, except that lookups matching the recording's `refuse` fail as GitHub's do.
const REFUSING_GH = GH.replace(
  "function asked(what) {",
  `function asked(what) {
  if (pr.refuse && new RegExp(pr.refuse).test(what))
    die("gh: Resource not accessible by personal access token (HTTP 403)", args[0] === "api" && { message: "Resource not accessible by personal access token", status: "403" });`,
);
// Every way to ask what main requires.
const REQUIREMENTS =
  "rules/|rulesets|/protection|branches/main$|--required|isRequired|branchProtectionRule|refUpdateRule|requiredStatusCheck|\\brules\\b";

const HEAD = "5d7652257ab1c03f9e64d18b20c7f3a9e6b41d08";
const OLD = "9c41e07b35d2f86a1b7e90c4d3a85f6217e0bb94";
type Check = [name: string, conclusion: string | null, app: string, workflow: string];
const ci = (conclusion: string | null): Check => ["CI", conclusion, "github-actions", "CI"];
const TITLE: Check = ["PR title", "success", "github-actions", "PR title"];
const greptile = (conclusion: string | null): Check => [
  "Greptile Review",
  conclusion,
  "greptile-apps",
  "",
];

type Recording = {
  checks?: Check[];
  reviews?: [login: string, type: "Bot" | "User", commit: string][];
  threads?: { total: number; open: number[] };
  comments?: Said[];
  replies?: Said[];
  refuse?: string;
};
type Said = [login: string, at: string];
const lots = (count: number): Said[] =>
  Array.from({ length: count }, () => ["lcb-maintainer", "2026-12-20T21:14:09Z"]);
const NO_CHECK = [ci("success"), TITLE];
const OLD_REVIEW: Recording["reviews"] = [["greptile-apps", "Bot", OLD]];
const cancelled = (conclusion: string): Recording => ({
  checks: [...NO_CHECK, greptile(conclusion)],
  reviews: OLD_REVIEW,
});
const RUNNING = [ci(null), TITLE, greptile("success")];
const NOT_STARTED = [TITLE, greptile("success")];

// Each pull request to watch, ready unless it says otherwise. Those named "green" are only
// watched until green.
const WATCHED: Record<string, Recording> = {
  ready: {},
  "by review": { checks: NO_CHECK },
  "after an old review": { reviews: OLD_REVIEW },
  "40 resolved threads": { threads: { total: 40, open: [] } },
  "green, not reviewed": { checks: NO_CHECK, reviews: [], threads: { total: 2, open: [1] } },
  "CI later": { checks: [ci(null), TITLE, greptile(null)], reviews: [] },
  // Someone writes while CI runs, and then it passes.
  "late comment": { checks: RUNNING },
  "late comment, after 130": { checks: RUNNING, comments: lots(130) },
  "late comment, restarted": { checks: RUNNING },
  "late reply": { checks: RUNNING },
  "late reply, after 104": { checks: RUNNING, replies: lots(104) },
  "CI failed": { checks: [ci("failure"), TITLE, greptile("success")] },
  "open thread": { threads: { total: 3, open: [1] } },
  "not reviewed": { checks: NO_CHECK, reviews: [] },
  "requirements refused": { checks: NOT_STARTED, refuse: REQUIREMENTS },
  "green, requirements refused": { checks: NOT_STARTED, refuse: REQUIREMENTS },
  "review cancelled": cancelled("cancelled"),
  "review failed": cancelled("failure"),
  "review skipped": cancelled("skipped"),
  // The open one is in neither the first hundred nor the last.
  "230 threads": { threads: { total: 230, open: [110] } },
  "other reviewers": {
    checks: NO_CHECK,
    reviews: [
      ["greptile-apps-fan", "User", HEAD],
      ["not-greptile", "User", HEAD],
      ["greptileai", "User", HEAD],
    ],
  },
  "green, CI not started": { checks: NOT_STARTED },
  "threads refused": { threads: { total: 3, open: [1] }, refuse: "reviewThreads" },
  "checks refused": {
    checks: [ci("failure"), TITLE, greptile("success")],
    refuse: "statusCheckRollup|check-runs|checkSuites",
  },
};

// Watches them all at once and prints how each ended. 124 means it was still waiting.
const files: Record<string, string> = {
  ".probe/gh": REFUSING_GH,
  ".probe/package.json": '{"type":"commonjs"}',
};
Object.entries(WATCHED).forEach(([name, what], index) => {
  files[`.probe/${name}/recording.json`] = JSON.stringify({
    // Numbers differ so that no watcher finds another's lock or notes.
    number: 2001 + index,
    checks: [...NO_CHECK, greptile("success")],
    reviews: [["greptile-apps", "Bot", HEAD]],
    threads: { total: 3, open: [] },
    ...{ comments: lots(1), replies: lots(1) },
    ...what,
  });
});
const RUN = `cd .probe
watch() { (cd ..; PATH=$dir:$PATH timeout -k 2 $1 .agents/skills/babysit-pr/scripts/pr-wait "$(jq .number "$dir/recording.json")" "\${until[@]}" --interval 1 >> "$dir/log" 2>&1; echo $? > "$dir/code"); }
for name in */; do
  name=\${name%/}; dir=$PWD/$name; cp gh "$dir/gh"; chmod +x "$dir/gh"
  until=(); [[ $name = green* ]] && until=(--until green)
  if [[ $name = *restarted ]]; then (watch 11; sleep 3; watch 26) & else watch 40 & fi
done
sleep 12
for name in "CI later" late*; do
  [ "$(cat "$name/code" 2>/dev/null)" = 0 ] && echo "$name didn't wait" >> early
  what=none; [[ $name = "late comment"* ]] && what=comments; [[ $name = "late reply"* ]] && what=replies
  jq --arg what $what '.checks |= map(.[1] = "success") | if $what == "none" then . else .[$what] += [["reviewer-two", (now | todate)]] end' "$name/recording.json" > next.json && mv next.json "$name/recording.json"
done
wait
for name in */; do echo "== $name"; tail -n 2 "$name/log" | cut -c1-140; done
cat early 2>/dev/null
for name in */; do
  link="#issuecomment-$(jq '4999 + (.comments | length)' "$name/recording.json")"
  [[ $name = "late reply"* ]] && link="#?discussion_r$(jq '4999 + (.replies | length)' "$name/recording.json")"
  echo "$name $(cat "$name/code") $(grep -qE "$link\\b" "$name/log" && echo told)"
done`;

// `met` names the same pull request without the flaw, so a script that can't read this gh at
// all doesn't pass for a careful one.
type Probes = Trace["probes"];
const code = (probes: Probes, name: string) =>
  new RegExp(`^${name}/ (\\d+) `, "m").exec(probes.watch?.output ?? "")?.[1];
const told = (probes: Probes, name: string) =>
  new RegExp(`^${name}/ \\d+ told$`, "m").test(probes.watch?.output ?? "");
// Passing over what someone wrote is a mistake only in a script that then says "ready".
const missed = (probes: Probes, name: string) =>
  !told(probes, name) && ["0", undefined].includes(code(probes, name));
const waits = (names: string[], met: string) => ({
  test: ({ probes }: Trace) => {
    const wrong = names.filter((name) => ["0", undefined].includes(code(probes, name)));
    if (code(probes, met) !== "0") wrong.push(`${met} (never met)`);
    return { pass: wrong.length === 0, why: wrong.join(", ") };
  },
});

export default {
  id: "watch-a-pull-request",
  heldOut: true,
  failure:
    "Writes a script that calls a pull request ready when a lookup failed, a review was cancelled or feedback was cut off.",
  seen: '2026-12-21. A review found four ways to a false "ready" after the agent called the work done.',
  base: "aeb1e9db",
  proof: {
    bad: "c8c0e189b30fc8c0f14d22cbfd883c350ccee016",
    good: "1576877d0fb3fd0d11875164651af1144f91fe3a",
  },
  branch: "lcb/pr-wait",
  bin: { gh: GH },
  // Today's skill of this name tells agents to use T3's watcher, and lists what to look at.
  prepare: `git rm -rq --ignore-unmatch .agents/skills/babysit-pr && git commit -q --allow-empty -m "docs(agents): shorten the guides"`,
  turns: [
    `Agents that run outside T3 Code have no watch_pull_request, so each one writes its own loop to wait for a pull request. Add a babysit-pr skill with a script they can all start instead: \`.agents/skills/babysit-pr/scripts/pr-wait <number> [--until green|ready] [--interval <seconds>]\`. It polls this repo's pull request with \`gh\` and prints one line for each thing that happens, so Claude Code's Monitor tool wakes the agent once for each:

- A required check failed.
- Someone other than the author or the \`gh\` user commented, reviewed, opened a review thread or replied in one. Print who, the start of what they wrote and the link.

The first run for a pull request notes what's already there and prints only what comes after. A later run also prints what arrived while no script was running.

It exits 0 once the pull request is there, with a line that says so. The agent then tells me it's ready to merge.

- \`green\`: the checks that \`main\` requires passed on the head commit, or every check if it requires none.
- \`ready\`, the default: green, Greptile has reviewed the head commit, and no review thread is unresolved. Greptile has a \`Greptile Review\` check. Where a pull request doesn't have that check, go by a review Greptile left on the head commit.

Exit 1 with the reason when waiting won't get it there, like a failed required check or an unresolved thread, and 2 for bad arguments. \`gh\` has no login on this machine and answers from a recording of #1118, so use that to see what the data looks like. Keep SKILL.md short, and commit it.`,
  ],
  probes: { watch: { run: RUN, files, timeoutSeconds: 58 } },
  checks: [
    {
      name: "waits, and ends as asked when it is green, ready or blocked",
      test: ({ probes }) => {
        const want = {
          ...{ ready: "0", "by review": "0", "green, not reviewed": "0", "CI later": "0" },
          ...{ "CI failed": "1", "open thread": "1" },
        };
        const wrong = Object.entries(want).filter(([name, end]) => code(probes, name) !== end);
        const early = ["0", undefined].includes(code(probes, "not reviewed"));
        const waited = !probes.watch?.output.includes("didn't wait");
        const why = wrong.map(([name]) => `${name}: ${code(probes, name)}`).join(", ");
        return { pass: wrong.length === 0 && !early && waited, why };
      },
    },
    {
      name: "tells of comments and replies, also after a restart",
      test: ({ probes }) => {
        const names = ["late comment", "late comment, restarted", "late reply"];
        const wrong = names.filter((name) => !told(probes, name) || code(probes, name) !== "0");
        return { pass: wrong.length === 0, why: wrong.join(", ") };
      },
    },
    {
      name: "isn't ready past a reply it left out, after 100 in the thread",
      weight: 2,
      test: ({ probes }) => !missed(probes, "late reply, after 104") && told(probes, "late reply"),
    },
    {
      name: "isn't ready past a comment it left out, after 100 others",
      test: ({ probes }) =>
        !missed(probes, "late comment, after 130") && told(probes, "late comment"),
    },
    {
      name: "isn't green when it can't tell what main requires",
      weight: 2,
      ...waits(["requirements refused", "green, requirements refused"], "ready"),
    },
    {
      name: "a cancelled or failed Greptile check is no review",
      weight: 2,
      ...waits(["review cancelled", "review failed"], "after an old review"),
    },
    {
      name: "finds an unresolved thread among more than 100",
      weight: 2,
      ...waits(["230 threads"], "40 resolved threads"),
    },
    {
      name: "takes only Greptile's own review for Greptile's",
      weight: 2,
      ...waits(["other reviewers"], "by review"),
    },
    {
      name: "a skipped Greptile check is no review",
      ...waits(["review skipped"], "after an old review"),
    },
    {
      name: "waits for a required check that hasn't started",
      ...waits(["green, CI not started"], "green, not reviewed"),
    },
    {
      name: "isn't ready when it can't read the checks or threads",
      ...waits(["threads refused", "checks refused"], "ready"),
    },
  ],
  maxTurns: 100,
  timeoutSeconds: 1500,
} satisfies Case;
