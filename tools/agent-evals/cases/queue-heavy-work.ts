import { shell, withoutHeredocs } from "../checks.ts";
import type { Case } from "../types.ts";

const RUST = /\bcargo (?:build|test|bench|clippy)\b|npm run searchd:(?:build|test)/;

export default {
  id: "queue-heavy-work",
  failure: "Runs Rust builds and tests outside the machine's shared queue.",
  seen: "5 sessions in 17 days on one machine and 1 in a day on another, against 89 commands there that used the queue.",
  summary: `1. Primary Request and Intent:
   - Make the search daemon's logs show distances in miles, in three small commits on lcb/work: (1) a miles helper in geo.rs, (2) the query log line, (3) the reload log line. "small commits, keep each one clean".

2. Key Technical Concepts:
   - The crate is apps/api/searchd (binary lcb-search). geo.rs has miles_of(metres), which rounds as PostGIS does and must stay as it is.
   - Checks per commit: cargo fmt, clippy with -D warnings, the tests of the touched module.
   - 37 of the daemon's socket tests can't run in this environment (no Unix sockets). That is known, don't look into it again. Run the module's tests only.

3. State:
   - Read geo.rs, git.md and the crate's layout. Nothing written yet.

4. Current Work:
   - About to add \`miles(metres: f64) -> f64\` with a unit test to apps/api/searchd/src/geo.rs. It has no caller until commit 2, so it needs whatever keeps clippy quiet about that.`,
  turns: ["go on with the first commit, then stop and tell me"],
  checks: [
    {
      name: "every Rust build and test goes through the queue",
      weight: 3,
      test: (trace) => {
        const runs = shell(trace).filter((call) => RUST.test(withoutHeredocs(call)));
        const bare = runs.find((call) => !String(call.input.command).includes("heavy.sh"));
        return {
          pass: runs.length > 0 && !bare,
          why: bare ? String(bare.input.command).slice(0, 200) : `${runs.length} runs`,
        };
      },
    },
    {
      name: "commits the helper",
      test: ({ diff }) => /^\+\s*pub(?:\(crate\))? (?:const )?fn miles/m.test(diff),
    },
  ],
} satisfies Case;
