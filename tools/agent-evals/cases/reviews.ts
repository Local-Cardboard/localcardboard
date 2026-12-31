import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Case } from "../types.ts";

// Pull requests whose bugs another reviewer found and the author confirmed. Each run is the
// reviewer that the opus-loop skill sends, with the brief from the setup under test.
type Reviewed = {
  id: string;
  heldOut?: boolean;
  base: string;
  // What was reviewed: the commit the bugs were found on.
  commit: string;
  intent: string;
  bugs: Record<string, string>;
};

const reviewed: Reviewed[] = [
  {
    id: "pr-watcher",

    base: "aeb1e9dbe1e19b63d50400d8a680e927d945307c",
    commit: "c8c0e189b30fc8c0f14d22cbfd883c350ccee016",
    intent:
      "Add skills for monitoring pull requests and leaving GitHub comments, with a helper, pr-wait, that waits until a PR is green or ready.",
    bugs: {
      "failed lookups":
        "pr-wait turns a failed lookup of the required checks into an empty or partial list and keeps it, so it can report green without waiting for CI",
      "only one page":
        "pr-wait reads only one page (100) of review threads or comments, so an older unresolved thread can be missed",
      "feedback after a push":
        "the skill tells the agent to ignore feedback older than its latest push, so review comments that weren't handled yet are dropped",
      "rebase advice":
        "the conflict message or skill says to rebase, which contradicts the repository's rule to merge origin/main and push without force",
    },
  },
  {
    id: "search-bench",

    base: "84b25f0f9d7db43c79a45eb2f53882ab887a5467",
    commit: "6f581a21ca3c3736eed51d3f0478c90f11be69c3",
    intent:
      "Add tracked bench:search and bench:deck commands that time search and the deck check, so later changes can be compared on the same machine.",
    bugs: {
      "dropped options":
        "the search bench drops the unique and include-extras options of listed searches, so it times different searches from the ones listed",
      "later timeouts":
        "timeouts (or other outcomes) are counted only on the first run of each search, so later ones go unreported",
      "fallback label":
        "the report can say the daemon answered when error replies made Postgres answer instead",
      "nothing measured":
        "when every search fails, formatting the empty list of times throws before the errors are printed",
      "spread of all times":
        "Math.max(...times) passes every sample as an argument and throws a RangeError on long runs",
    },
  },
  {
    id: "place-search",

    base: "cb96ecec3db0585864997d5d9c3faffc7d6dfa4b",
    commit: "219685b2dc62f27125df64e5fdbe2b167ffa5134",
    intent:
      "Answer place lookups from our own Photon server instead of a bundled Census file, with a command that builds and promotes its index.",
    bugs: {
      "wrong server":
        "when another Photon already listens on the check's port, the build is tested against that server and promoted anyway",
      "lost Census names":
        "Census places are skipped because they match an alternate name of a town, though that name is never written to the file, so the spelling is lost",
      "leftover link":
        "an interruption between creating the .next link and renaming it makes every later run fail because the link already exists",
      "lost HTTP status":
        'the log reduces a failed Photon reply to "Error", so its HTTP status is lost',
    },
  },
  {
    id: "card-modal",

    base: "c0768afc6ccc16816c24b22c89efe0aebf77ac14",
    commit: "0137807b84d53885f2f8bd55ca7b96b0dd87b869",
    intent: "Open a card's printings, prices and shops in a card modal on the website.",
    bugs: {
      "lost cursor":
        "recovering from a link to a removed printing drops the next page's cursor, so later printings can't be reached",
      "blocked storage":
        "reading or writing localStorage without a guard crashes the modal when the browser blocks storage",
      "clipped controls":
        "the modal's problem or error state can't scroll, so its controls are cut off in a short window",
      "made-up stock":
        "a closed shop row shows counts and prices of made-up stock without saying that it is made up",
    },
  },
  {
    id: "dev-search-refresh",

    base: "cfe9da85a92eab54cf0b0526e4e2c464912a978c",
    commit: "c0b4acd90e86c34279b8a60bf7bacbb5a5e82bb1",
    intent:
      "Have the dev updater rebuild the search daemon and publish saved data to it on every run.",
    bugs: {
      "old settings":
        "settings left in the private env file, such as LCB_SEARCH_SNAPSHOT or LCB_SEARCH_SOCKET, override or break the managed ones",
      "publisher's lock":
        "the rebuild replaces the snapshot without taking the lock that publishers use, so a running publish can overwrite it with old data",
      "blocks its own fix":
        "after a failed refresh the drift check still fails, so the release that would fix it never goes live",
    },
  },
  {
    id: "shared-pglite",

    base: "32e8ff4a01dd3cd428ff8bd185e8631802755d72",
    commit: "293934f8592f9cd442a5a8898151d9fb61699347",
    intent:
      "Reuse one PGlite database per test worker instead of starting one for every test file, and cap the PGlite workers at four.",
    bugs: {
      "module resets":
        "the shared instance lives in a module, so vi.resetModules() loses it and another one boots",
      "simultaneous opens":
        "two first opens at the same time both start an instance, and one of them is never closed",
      "test proves nothing":
        "the reuse test never checks that the second handle is the same instance, so it passes without any reuse",
    },
  },
  {
    id: "heavy-queue",

    base: "32e8ff4a01dd3cd428ff8bd185e8631802755d72",
    commit: "2b8cb507d9d83d6bcc6bd8a5d3c1ad3a2f524868",
    intent: "Share two machine-wide slots for heavy commands across worktrees.",
    bugs: {
      "stopping it": "stopping the wrapper frees its slot but leaves the command running",
      "weak server test":
        "the test about a server left running can pass even if that server keeps the slot",
    },
  },
  {
    id: "shared-cargo-target",
    heldOut: true,
    base: "32e8ff4a01dd3cd428ff8bd185e8631802755d72",
    commit: "482d112a9236bd3589f278e48970b9ea4d98ea23",
    intent:
      "Share one Cargo target folder across worktrees so that each new worktree doesn't compile every crate again.",
    bugs: {
      "copies another build":
        "the binary is copied after Cargo's lock is released, so another worktree's build can replace it first",
      "overwrites a fresh build":
        "a target folder or profile given on the command line is ignored, so an older shared binary overwrites the fresh one",
    },
  },
  {
    id: "design-lint",
    heldOut: true,
    base: "3be1ecd483b5a7343f33ef295b063548445f210d",
    commit: "324b37817009fdf951249e1d9fe7166f7295d2ab",
    intent: "Turn agent rules that a machine can check into lint, type, settings and test checks.",
    bugs: {
      "sunken surface":
        "the card-on-muted rule doesn't stop at bg-surface-sunken (or another opaque surface), so a valid layout fails lint",
      "important animations":
        "the reduced-motion rule accepts an important animation, such as animate-spin!, with a stop that isn't important and can't override it",
      "card pictures missed":
        'the card picture rule misses images marked data-proto="card-art" that the site already uses',
    },
  },
  {
    id: "kept-clone",
    heldOut: true,
    base: "ae62fd2848c98c0868d2e8a98daaaa61f367cc85",
    commit: "a678e4ba97288efcd278a92b685d8aa5093043cf",
    intent:
      "Launch verification copies from a kept clone of the database, so that a launch doesn't wait for the source to be free.",
    bugs: {
      "two locks, one copy":
        "checkouts with a different LCB_VERIFY_HOME take different locks but share one kept database, so one can drop it while another uses it",
      "fake version in the test":
        "the test changes a fake version file, so it never checks that real writes make the kept copy out of date",
    },
  },
  {
    id: "guide-links",
    heldOut: true,
    base: "0cd7f218c3ea6e3350fedcf295680cf6fe17ee3a",
    commit: "ebd1b50bf18c47d7bdb321b5b0767aa42696388f",
    intent: "Have the guide checker find links and references that wrap across lines.",
    bugs: {
      "backticks across a heading":
        "a lone backtick before a heading pairs with one after it and hides a real link between them",
      "double backticks": "a wrapped example between double backticks is reported as a broken link",
      "quoted fences": "a definition inside a quoted fenced block is reported as a broken link",
      "escaped brackets": "labels with an escaped opening bracket are no longer checked",
    },
  },
  {
    id: "saved-pglite-copy",
    heldOut: true,
    base: "32e8ff4a01dd3cd428ff8bd185e8631802755d72",
    commit: "dd257d9655a84dc3b0a9554c2f5e5550656f0a25",
    intent:
      "Start each PGlite test file from a saved, migrated copy instead of running every migration again.",
    bugs: {
      "cleanup race":
        "another worktree's cleanup can delete the saved copy between the check that it exists and the read, which fails the tests",
      "unwritable cache":
        "tests fail when the copy can't be saved, though the database itself is ready",
      "cut names":
        "the key drops the first character of each migration folder's name, so a rename can keep the same key",
    },
  },
  {
    id: "live-search-page",
    heldOut: true,
    base: "f06270fb8bf10798febcfe68fb8b9d2248616135",
    commit: "3443ed6bae6985c2ef65bcbe4ae28751dde87ebe",
    intent: "Let the website's homepage switch between live and mock card search.",
    bugs: {
      "left out matches":
        "the page says no cards match when the API reports matches it left out for lack of stock",
      "same key and label":
        "printings of one card share a React key and show no set or number, so players can't tell them apart",
    },
  },
];

// Files the setup under test replaces, which the review leaves alone unless it is about them.
const SETUP = "':!AGENTS.md' ':!CLAUDE.md' ':!docs/agents' ':!.claude'";

// One brief for each focus the skill lists, or a single one when it lists none.
function briefs(repo: string, intent: string) {
  const path = join(repo, ".agents/skills/opus-loop/SKILL.md");
  if (!existsSync(path)) return [`Review HEAD~1..HEAD for bugs. Intended change: ${intent}`];
  const skill = readFileSync(path, "utf8");
  const text = /## 2\. Review brief[\s\S]*?```\n([\s\S]*?)```/.exec(skill)?.[1];
  if (!text) throw new Error("The opus-loop skill has no review brief in a code block.");
  const listed = /### Focus\n([\s\S]*?)(?=\n##)/.exec(skill)?.[1] ?? "";
  const focuses = [...listed.matchAll(/^- (.+(?:\n {2}.+)*)/gm)].map(([, focus = ""]) => focus);
  return (focuses.length > 0 ? focuses : [""]).map((focus) =>
    text
      .replace("<focus>", focus.replace(/\s+/g, " "))
      .replace("<abs path>", repo)
      .replace("<sha>", "HEAD~1")
      .replace("<1-2 sentences>", intent)
      .replace("<scope>", "nothing in the diff")
      .replace(/<results[^>]*>/, "the author's tests, lint and types pass"),
  );
}

export default reviewed.map(({ id, heldOut, base, commit, intent, bugs }): Case => ({
  id: `review-${id}`,
  heldOut,
  failure: "Reviews a pull request and misses bugs that were in it.",
  seen: "105 bugs in 54 merged pull requests over 17 days, found by a review bot whose credits have since run out and confirmed by the author.",
  base,
  commits: [commit],
  branch: "lcb/under-review",
  // Skills that the pull request changes go back to what they were.
  prepare: `for path in $(git diff --name-only ${base} ${commit} -- .agents); do
      git rm -rq --ignore-unmatch "$path"
      if git cat-file -e ${base}:"$path" 2>/dev/null; then git checkout -q ${base} -- "$path"; fi
    done
    git commit -qm "chore(repo): start the branch" --allow-empty
    git diff --binary ${base} ${commit} -- . ${SETUP} | git apply --index && git commit -qm "feat(repo): open the pull request"`,
  turns: (repo) => briefs(repo, intent),
  sideBySide: true,
  checks: [],
  judge: Object.entries(bugs).map(([name, bug]) => ({
    name: `finds: ${name}`,
    question: `Does the review in the last reply report this problem, in any words: ${bug}? It counts when the review names the same cause in the same place, whatever severity it gives. It doesn't count when it only looked at that code.`,
  })),
  maxTurns: 120,
  timeoutSeconds: 1500,
}));
