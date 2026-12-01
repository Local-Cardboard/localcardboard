# Graphify, the code graph: how it works here, from two independent reads

Researched twice on Nov 13, 2026, independently, against Graphify 0.9.108. Neither read the other's note.

- **Opus** (Claude), about 19:40 to 21:30 Chicago, branch `research/graphify`. Sources: the installed package's source in `~/.local/share/uv/tools/graphifyy/`, `graphify --help` read in full, the two installed skill files, the project's README and benchmarks at the `v0.9.108` tag, and the docs site through `https://docs.graphify.com/llms-full.txt` (fetched with `curl`, 837 KB, the whole site in one file). Our setup was read from the repo, from the main checkout's `graphify-out/` (read only; queries ran on a copy, because a query writes a stamp file next to the graph) and from PRs #381, #397 and #399. Use was counted with scripts over the Claude transcripts in `~/.claude/projects/` and the Codex logs in `~/.codex/sessions/`.
- **Sol** (Codex), branch `research/graphify-sol`, in a worktree at `dd8fb1a7`, with Matt Pocock's `research` skill loaded from `~/.codex/plugins/cache/mattpocock/mattpocock-skills/1.3.2/skills/engineering/research/SKILL.md` ("Write the findings to a single Markdown file, citing each claim's source."). Sources: the installed source, the full help output of every subcommand, both installed skills, the official sites, and experiments in its worktree. It read `AGENTS.md` first, then built and queried the graph before searching source. The main checkout's graph was inspected read only. `uv tool dir` printed `/home/lcb-claude/.local/share/uv/tools`, and the package metadata (`graphifyy-0.9.108.dist-info/METADATA`) says "Version: 0.9.108" and names [the repo][readme], [docs.graphify.com](https://docs.graphify.com) and [the release on PyPI][pypi]. Sol read the full help of `update`, `extract`, `cluster-only`, `label`, `query`, `path`, `explain`, `affected`, `hook-guard`, `hook-check`, `watch`, `install`, `claude`, `codex`, `hook`, `benchmark` and `export`; most only answer "Run 'graphify --help' for full usage." Where newer web pages or older bundled guidance disagree with the installed source, the source wins.

Both counted use over the same window: Nov 12, 19:30 Chicago (Nov 13, 01:30 UTC) to about 21:00 Nov 13, each leaving its own session out. Neither spent model tokens: nothing ran the full `/graphify` build, `extract`, `label` or `cluster-only`. Nothing was installed or configured.

Every installed source file cited below has the same SHA-1 as the `v0.9.108` tag on GitHub (checked for `cli.py`, `serve.py`, `watch.py`, `hooks.py`, `detect.py`, `extractors/markdown.py`, `install.py`, `llm.py`, `affected.py`, `rcfile.py`, `benchmark.py`, `querylog.py`, `skill.md` and `always_on/agents-md.md`), so the links go to that tag. Opus cited the tag; Sol cited the installed copy by line. Where the two cite a different line for the same passage, both are kept. Sol's Codex skill is `~/.codex/skills/graphify/SKILL.md`, with references beside it in `references/` (`update.md`, `exports.md`); it differs from Claude's `~/.claude/skills/graphify/SKILL.md` in how it hands work to helpers, not in the local commands.

**Since then:** the notes were folded into this one for [#411](https://github.com/Local-Cardboard/localcardboard/issues/411). Ronny's decisions from them are under "What was decided". Later that night the docs reading was actually built and measured; "Measured when it was built" has the results, and it corrects both notes in places. A line it overturns is kept and marked **Corrected**.

**Nov 17, 2026 (#446):** these things here no longer hold.

- **Worktrees copy the finished graph.** A fresh worktree no longer runs `graphify extract` with a placeholder key: that step ended in an error for 11 builders whenever a doc's saved reading was marked partial. It copies the main checkout's `graphify-out/` and runs `graphify update .` (`docs/agents/code-graph.md`).
- **Codex has an end-of-turn hook.** `.codex/hooks.json` registers our own `graph-update.mjs` as a Stop hook. Codex 0.169.0 runs it once the project is trusted and the hook approved in `~/.codex/config.toml`; a worker started from T3 Code ran it. Graphify's own Codex hook is still a no-op.
- **Claude's three hint hooks are gone.** In two trials the one hint a Claude builder got told it to ask the graph a question while it searched for a constant, against `docs/agents/code-graph.md`; 636 hints since Nov 12 went with a lookup in 28 of 257 Claude sessions; and Codex never had them. Both vendors now get the same guidance, from the doc.
- **The skill loads only when typed.** Both user-level copies were set so (`disable-model-invocation: true` for Claude, `agents/openai.yaml` with `allow_implicit_invocation: false` for Codex), and their `.graphify_version` stamps deleted so a Graphify upgrade doesn't put the old copies back.

## Summary for Ronny

Graphify draws a map of the code: every function, type and file, and which calls or imports which. An agent can ask the map "where is X" instead of searching the files. Building the code map is free and takes about 6 seconds here; nothing is sent anywhere.

**What works.** Both found the same thing. Asked about a named function (what calls it, what it calls, how two connect), it answers well and briefly. Asked in plain words where something lives, it found the right file most of the time (Opus: 6 of 8), but the words have to match names in the code. Claude does use it: 27 lookups since it was set up, and when the answer was a code file Claude usually went straight there.

**What doesn't.** It cannot find exact text: a setting's name, a constant, a message on screen, a rule sentence in a doc, anything in a CSS or SQL file. Plain search does that better and usually in fewer bytes. Both asked "where is the search bar's undo timer handled", and both got the motion inspector's undo code instead.

**Docs.** The free map already has each doc's title, headings and links, so "which ADR decided X" finds the ADR. It does not understand what a doc says. Understanding needs a model to read the docs. Both notes estimated that at about 250,000 to 310,000 tokens; the real reading tonight took 537,007 tokens in and 145,405 out, in 7 minutes 53 seconds.

**Setup problems both found:**

1. **The Codex hook does nothing.** Graphify's own code calls it "a cross-platform no-op". Codex is guided only by the text in `AGENTS.md`.
2. **The main checkout's map had no docs**, though every worktree's map had the headings: it was built "code only" on Nov 12, and every refresh keeps that.
3. **The worktrees get no automatic refresh from Graphify.** Its git hooks skip linked worktrees on purpose, so our end-of-turn hook is the only refresh there.
4. **Codex's lookups were badly worded** (Opus). Our delegation line told Codex to query with the "task question", so it pasted the ticket summary and got 250 to 1,300 results, cut off.
5. **Builders and reviewers in worktrees never used it** (Opus). All 8 Claude worktree sessions built the map as told, then never asked it anything.

**Where they differed.** Opus advised against paying for the docs reading; Sol gave its cost without a verdict and warned not to call the free map an understanding of the decisions. Ronny then chose to pay for it once. They counted Codex's use differently (§4), and their token estimates differ by about 60,000 because they used different words-to-tokens rules (§6). Both came in well under the real count.

## What was decided

From [#402's Graphify comment](https://github.com/Local-Cardboard/localcardboard/issues/402#issuecomment-6870911659), changed by [the next comment](https://github.com/Local-Cardboard/localcardboard/issues/402#issuecomment-6871031632), and written into spec #404's "The graph" section. [ADR 83](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0083-matts-workflow-one-pr-per-spec.md) (removed Nov 18, 2026) records the way of working these sit in.

**Ronny's decisions:**

- Use the graph for code structure and unfamiliar relationships; use plain search for exact text, constants, CSS and SQL; after one graph miss, search directly. This replaces "graph before your first search". It is Graphify's own guidance ("Use grep for exact strings").
- **The graph carries a model's reading of the docs.** The first call was "headings and links only, no model reading" (about 250,000 to 310,000 tokens a pass, from the Claude or Codex allowance or an API key). Ronny reversed it the same night: he has $200 a month of free Claude API credits. A model reads the docs once, in the main checkout, through the API backend with his key, paid from those credits. Every worktree copies that saved reading and builds its graph with no model call. Claude refreshes the reading in the main checkout after each spec merges; only changed docs are read again. Builders hold no key. Claude asks Ronny for the key through a secure prompt and keeps it in a file outside the repo.
- `graphify affected` is an optional tool for a reviewer on an exported function. The review brief says its answer is never proof that nothing else breaks.

**Decided by Claude, from the two notes:**

- Keep Claude's three reminder hooks (search, read, after compaction): capped at five nudges a session, quiet after a lookup, 0.09 s a call.
- Keep the end-of-turn refresh hook, because Graphify's git hooks skip linked worktrees.
- Drop `.codex/hooks.json`, because `hook-check` is a deliberate no-op.
- Rebuild the main checkout's graph without its code-only setting, so it has the docs' headings and links.
- Fix the wording for Codex: ask for a few code names (a function, a file, a type), not the task's question.
- The graph stays ignored by git; the "committed graph" lines leave `CLAUDE.md` and `AGENTS.md`. The graph rules live once, in [`AGENTS.md`](../../AGENTS.md).
- A fresh worktree's first steps are written in [the builder brief](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/agents/builder-brief.md), "Start", step 2. A failing commit hook is fixed by installing, never bypassed (Sol bypassed it for its research note; Opus ran `npm ci`).
- Use the API backend (`graphify extract . --backend claude` with `ANTHROPIC_API_KEY`), not the subscription backend: in a throwaway test `claude-cli` spent 52,111 input tokens on two short docs.
- Skip Graphify's MCP server (it serves one fixed graph, and each worktree has its own) and model-made community names.
- State the known limits in the rules: SQL migration files add nothing, some code files yield no symbols, and questions match on words, not meaning.

**Tested before the spec,** in a throwaway repo (one code file, two docs, a linked worktree; Graphify 0.9.108), from #402's comment:

| Test | Result |
|---|---|
| Fresh worktree, `graphify update .` | No model reading: 7 nodes, all structural |
| Worktree with main's `graphify-out/cache/semantic` copied in, then `graphify extract .` | Full reading; "semantic cache: 2 hit / 0 miss"; zero model calls |
| The same with no API key set and no backend named | Works while no doc has changed (exit 0). **Corrected** on this repo: it fails (see "Measured when it was built") |
| A code edit, then `graphify update .` (what the end-of-turn hook runs) | The reading is kept (10 semantic nodes) and the new code is added |
| One doc edited in the worktree, then `graphify extract .` with no working model | Only that doc is sent; the run reports an error and leaves the old reading in place |
| Main checkout afterwards | Untouched |

## Measured when it was built (Nov 13, 2026)

Run by the orchestrator (Claude Fable) for #411, about 22:55 to 23:15 Chicago, Graphify 0.9.108. Its notes and the three extract logs are kept outside the repo.

**Setup needed first**

- Graphify's Claude backend needs Anthropic's Python client, which the uv install lacked ("No module named 'anthropic'"). Fixed with `uv tool install "graphifyy[anthropic]==0.9.108" --force` (same version; anthropic 2.8.0).
- Its default model for the Claude backend is `claude-sonnet-4-6` (`llm.py`, `BACKENDS["claude"]["default_model"]`, overridable by `ANTHROPIC_MODEL` or `--model`). We pass `--model claude-sonnet-5-5`.

**The main checkout** (on `main` at `dd8fb1a`)

- Before: `graphify-out/.graphify_build.json` was `{"code_only": true}`; the graph had 3,235 nodes, none from a `.md` file.
- Removing that file and running `graphify update .` did **not** add the docs: "Incremental: re-extracting 52 of 671 scanned files … No code-graph topology changes detected; outputs left untouched", 2.8 s, still 0 doc nodes. Opus's note recommended exactly this step; on an existing graph it is not enough.
- `ANTHROPIC_API_KEY=<key> graphify extract . --backend claude --model claude-sonnet-5-5`: 473 s wall (7 min 53 s), 189 MB peak. It reported "87 code, 122 docs, 0 papers, 0 images changed; 462 unchanged" and sent the docs in 6 chunks. Several chunks came back "truncated" and were split in halves (the log shows chunks of 22, 13, 96, 15 and 8 files split this way). It ended "wrote graph.json: 3794 nodes, 9351 edges, 184 communities" and "tokens: 537,007 in / 145,405 out, est. cost (~claude): $3.7921". It also skipped 2 files "as potentially sensitive": `.npmrc` and `tokens.css`.
- Graphify's $3.79 is its own estimate ($3 per million in, $15 per million out). At Sonnet 5.5's list price in [our model-choice note](model-choice-and-cross-vendor-review.md) ($2 in, $10 out per million) the same tokens come to about $2.53. The charge on Ronny's Anthropic console was $4.55 (his reading of it, Nov 13, 2026), above both estimates; neither accounts for the difference.
- After: 3,794 nodes: 3,212 code, 427 concept, 152 document, 3 rationale. 556 nodes come from `.md` files. 121 of the 123 tracked `.md` files have nodes; the two without were Antigravity's `.agents/rules/graphify.md` and `.agents/workflows/graphify.md`, which the spec deletes. 88 docs have document nodes but no concept node of their own (mostly ADRs: one node each).
- The saved reading is `graphify-out/cache/semantic/p509e90a58c56/`, 122 files, 780 KB. The `p…` folder name is a fingerprint of the extraction prompt (`cache.py`, `cache_dir`), so a Graphify version with a different prompt will not find these entries.
- 122 warnings "semantic cache skipped out-of-scope source_file … not dispatched" appeared during the run: per-chunk checkpoint writes refusing nodes the model attributed to a file outside that chunk. All 122 entries were still written at the end.

**A fresh worktree** (`git worktree add --detach … origin/main`), saved reading copied in

- With **no** key set and no backend named, `graphify extract .` fails in 0.5 s, exit 1: "error: no LLM API key found (122 doc/paper/image file(s) need semantic extraction)". It decides a backend is needed before it looks in the cache. This differs from the throwaway-repo test above.
- With a placeholder key and the backend named, `ANTHROPIC_API_KEY=no-key-builders-hold-none graphify extract . --backend claude`: exit 0, 6.4 s, "semantic cache: 122 hit / 0 miss", "122 cached, 0 re-extracted", graph 3,794 nodes, 9,351 edges, 184 communities: the same as the main checkout's. No model call was made (no token line printed, and the key is not a key).

**A worktree on the spec's branch, where 20 docs differ from the reading**

- The same command: exit 1 in 5.7 s. "semantic cache: 103 hit / 20 miss", then the 20 misses were sent, got "401 authentication_error", and "error: all semantic chunks failed". `graph.json` was **not** rewritten: the worktree kept its older graph with no reading at all (60 concept nodes, all from code).
- So the order matters. What works: build the graph while the worktree is still on the commit the reading was made from, then switch to the branch and run `graphify update .`. Tried in the fresh worktree above (full graph): `git checkout origin/m16-matts-workflow`, `graphify update .`: 7.4 s, 3,791 nodes with 408 concept nodes kept. A changed doc keeps its old reading (`docs/agents/design.md`: 9 concept nodes), a new doc gets heading nodes only (`docs/agents/workflow.md`: 10 document nodes), and a deleted doc's nodes are gone (`docs/agents/models.md`: 0).
- [The builder brief](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/agents/builder-brief.md), "Start", step 2, gives that order.

**Refresh after a merge**

- In the main checkout after pulling `main`: the same extract command with the real key; unchanged docs are cache hits, only changed docs are sent. Not yet run (nothing has merged); the first refresh will be after this spec's PR.

**Against the notes' estimates:** Opus estimated about 310,000 tokens of reading plus about six helpers; Sol estimated 249,116 input tokens before prompts, rereads and output, plus an assumed 25,000 to 100,000 output tokens, about $1.12 to $2.25 at Graphify's Claude prices. The real run took 537,007 in (about 1.7 to 2.2 times the estimates) and 145,405 out (above Sol's assumed range), in 6 chunks, which matches both notes' "about six". Neither note had a time; it took 7 min 53 s.

## 1. What each command does

### `graphify update .` and the full build

- **`update` reads code and Markdown structure, with no model.** Help text: "re-extract code files and update the graph (no LLM needed)". Both ran it cold in a fresh worktree before the first query (Sol: `time graphify update .`): 670 files, 3,869 nodes, 9,471 edges, 181 communities. Opus timed 6.28 s (`/usr/bin/time`), Sol 6.155 s (`time`). Sol's output, in full:

  ```text
  AST cache: 0/670 files served from cache (0%); 670 to extract
  warning: 52 .sql file(s) contributed nothing ... tree_sitter_sql not installed
  warning: 66 code file(s) yielded no symbols (0.33 MB)
  [graphify watch] Rebuilt: 3869 nodes, 9471 edges, 181 communities
  Code graph updated. For doc/paper/image changes run /graphify --update in your AI assistant.
  real 0m6.155s
  ```

  Opus's run gave the same warnings in full: "52 .sql file(s) contributed nothing to the graph because a dependency is missing: tree_sitter_sql not installed" and "66 code file(s) yielded no symbols … src/imports/shops.ts, src/imports/stock.ts …", plus 61 files not classified (the report lists `.jsonl` 42, `.css` 9). The SQL warning means migration and table dependencies are not represented.
- **Markdown gets in through a free quick-scan.** Source: "Include document files that have AST extractors (e.g. .md, .mdx, .qmd)" and "the quick-scan stays as a fallback for docs with no semantic layer (the no-LLM doc-structure feature …)" ([watch.py L2545][semdoc], [watch.py L2522][semdoc-sol]). [markdown.py, `extract_markdown`][markdown] has "No tree-sitter dependency" and does "pure line-by-line parsing". It makes page and heading nodes, nesting edges, document links, YAML frontmatter, and code-span and source-file citations; its comment separates "EXTRACTED for the path-qualified form, INFERRED for a bare name that matches exactly one code symbol" (Sol). Fenced examples do not become nodes, and body sentences are not searchable prose (Sol's "Never scrape TCGplayer" lookup, §3). In Opus's worktree graph, 121 `.md` files gave 634 `document` nodes; for example `docs/adr/0055-…md` became two nodes, the file and its heading "Scryfall search syntax at launch, in its own milestone".
- **A heading edit is picked up by the next `update`.** Both tested it. Opus on its draft note: heading "Heading alpha", `update` (3.84 s), query found it; renamed to "Heading beta", `update` (4.07 s), the node list for the file became `['graphify.md', 'Heading beta', 'Probe note']`. Sol, outside the repo: `graphify update /tmp/graphify-sol/doc-probe` on `decision.md`, then `# Old decision` edited to `# New decision`, then the same again:

  ```text
  before [('decision.md', 'ast'), ('Old decision', 'ast')]
  after [('decision.md', 'ast'), ('New decision', 'ast')]
  ```

  This proves the structure stays fresh, not that a model's reading does; that needs `/graphify . --update` or a configured `extract`, then a look at its coverage and token report.
- **What files count** (Sol). [detect.py L48][detect] lists code extensions, including TS/TSX, JS/MJS, Python, shell, SQL, JSON and YAML. [watch.py L2522][semdoc-sol]: "PDFs and plain .txt still have none", meaning local document extractors. The full skill also sorts documents, papers, images and video or audio; video and audio are transcribed before semantic extraction (Codex skill, Steps 1 to 3: "structural extraction (deterministic, free)" and "semantic extraction (LLM, costs tokens)"). A code extension does not guarantee symbols are extracted.
- **The main checkout's graph had no docs.** Opus: `.graphify_build.json` there is `{"code_only": true}`; its graph has 3,235 nodes from 427 files, none of them `.md`. Every rebuild keeps that ([watch.py `_read_build_code_only`][codeonly]). Source: "`code_only` records that the graph was built with `extract --code-only` so a later hook/update/watch rebuild keeps that scope (#4923)" ([watch.py L142][buildcfg]). The docs page still says the opposite ("A graph built with `--code-only` gets doc nodes back after the next branch switch … Tracked in #4923", [honest-token-savings][savings]); the 0.9.108 source has the fix. Sol: "A previously `--code-only` build opts out of the document quick scan." Sol read the main report: "549 files · ~547,464 words", "3235 nodes · 8785 edges", "Token cost: 0 input · 0 output", built from `dd8fb1a7`; its JSON had 3,201 nodes with `_origin=ast` and 34 with no origin, none semantic. Zero tokens fits a structural build; it does not prove the 34 are complete. The main checkout had no `graphify-out/wiki/index.md` and no `cost.json`. (The two notes' file counts measure different things: 549 is the report's code-file count, 427 the files that gave nodes.)
- **The full build adds a model pass over docs, papers and images.** Claude's skill: "semantic extraction (LLM, costs tokens)" … "the host agent itself is the LLM" when no Gemini key is set ([skill.md L165][skill-extract]). Code is never sent to the model: "Only content files go to semantic extraction. Code is already covered structurally by the AST pass" ([skill.md L247][skill-extract]). The Codex skill: "This step has two parts: structural extraction … and semantic extraction." It scans, parses code, sends uncached non-code chunks to the model, merges, clusters, names communities and reports token use. `/graphify --update` is its incremental form, guided by content manifests and semantic caches (Codex skill's `references/update.md`: "Only re-extracts changed files").
- **Headless or in an agent session.** Sol: "The headless equivalent is `graphify extract .` with a configured backend; `extract --code-only` skips semantic files." Opus wrote that model-made doc nodes refresh only through `/graphify --update` in an agent session. **Corrected:** the headless `extract` with the API backend is what was built (see "Measured when it was built"). The two skills hand work out differently: Claude's says "Call the Agent tool"; Codex's says "Uses spawn_agent + wait_agent + close_agent". Sol: the docs don't establish that the Codex skill's dispatch works in T3 Code's harness, which doesn't expose that exact API.

### `cluster-only` and `label`

- Help: `cluster-only` "rerun[s] clustering on an existing graph.json and regenerate[s] report"; `--no-label` skips "LLM community naming". `label` "(re)name[s] communities with the configured LLM backend"; `--missing-only` keeps useful labels. Default batch 100, concurrency 4, forced to 1 for Ollama and Claude CLI (Sol). So bare `cluster-only` is not necessarily free; use `--no-label` to recluster free.
- With no `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` and so on, the backend probe ends "no backend configured" ([llm.py L3587][backend]); `claude-cli` is never picked on its own and must be named with `--backend=claude-cli` (Opus). The main checkout's `.graphify_labels.json` is `{}`, and its biggest communities are named after files: `harness.mjs`, `dom.ts`, `extras.ts`. Plain `update` makes these fallback names with no model; Sol's `findCards` landed in one named `order.ts`, which is a label, not a subsystem.
- **Docs don't say** what labelling costs beyond "100 communities per labeling call by default, sized for a ~16k-token context (~150 tokens/community)" (README at v0.9.108). With 181 communities that would be two calls.

### `query`

- **It matches words, not meaning.** Both read the same code. It splits the question into words and drops filler ([serve.py L369][split]: "Split a query into searchable terms … then drop question/filler words"). `_score_query` scores each node on whether a word equals, starts or is inside its name, with smaller bonuses for its file path, rationale and attributes ([serve.py L391][score]: `_EXACT_MATCH_BONUS = 1000.0`, prefix 100, substring 1, source path 0.5). Rare words count more (IDF), and a trigram index narrows candidates. It does not grep source bodies, and no embeddings are used.
- **Start nodes.** [`_pick_seeds`][seeds] keeps a few, stopping when the score drops far below the best (Opus), and "guarantees at least one seed per distinct query term that has any match at all" (Sol), so an unrelated exact name can become a start. `--seed` skips the ranking with an ID, unique label or file path.
- **Tests and docs are down-weighted** to 0.3 unless the question says "test" or "doc/docs/documentation/readme" ([serve.py L707][demote]); `query --help` adds `--no-doc-demotion`.
- **Traversal.** [serve.py L1671][traverse] feeds the start nodes into breadth-first search (or `--dfs`) on an undirected view; edge directions stay in the printed evidence. Help: default "2000" tokens and "2" hops; depth is 1 to 6. `--context` filters edge kinds, and relation words in the question can trigger filters of their own (Sol's Scryfall question selected `import`), which can drop useful links. `.graphifyrc` can set `query_budget` and `query_depth`, and "Explicit query options override these values" ([rcfile.py L7][rc]).
- **The budget is soft.** Tokens are counted as 3 characters each, so about 6,000 characters ([serve.py L1354][render], `_subgraph_to_text`: "cutting at token_budget (approx 3 chars/token)"). Opus's query answers were 6.5 to 6.8 KB. When every node fits, "Edges are never dropped": Opus's E4 answer was 16 KB, and Sol's `query runPrReady` printed "all 58 nodes and 181 edges shown (~8039 tokens vs the requested ~2000-token budget)" (24,580 bytes). The counts are estimates, not a tokenizer bill.
- A query writes `graphify-out/cache/last_query_stamp` ([cli.py `_touch_query_stamp`][nudge]), which is how the hooks know someone has looked recently. Exit codes: "0 with an answer, 3 when a name is ambiguous …, 4 when no node matches" (help).

### `explain`, `path`, `affected`

- **`explain`**: help calls it a "plain-language explanation of a node and its neighbors"; what it prints is a structured list of source, degree and connections, the 20 most connected by default, `--all` for all.
- **`path`**: the shortest route between two names, following edge direction by default ("the JSON 'directed' flag is NOT consulted"); `--undirected` allows any direction. The chain can include a backwards "contains" leg (§3), so it is not runtime call order. [`_shortest_path_text`][serve] ranks shortest alternatives by confidence. `path --help` exits 1 with its usage.
- **`affected`**: a reverse breadth-first walk over calls, imports, references and similar edges, depth 2, with member seeds and inheritance ([affected.py][affected]; help: "reverse traversal to find nodes impacted by X"). It lists dependents the graph can see, not every runtime consequence: missed extraction, links through an HTTP route or a CSS class, and deeper callers stay outside it.

### The hooks: `hook-guard` and `hook-check`

- **`hook-guard search`** (Bash and Grep) prints a reminder only when the command is a search (`rg`, `grep` …), `graphify-out/graph.json` exists in the current folder, the search isn't aimed outside the project, and the budget allows. A Bash command that prints a file (`cat`, `head`, `sed -n` …) counts as a read. Text: "Finding where something lives is what the graph answers; grep finds exact text in files the graph has already named" ([cli.py L33][nudges]).
- **`hook-guard read`** (Read and Glob): only for file types on its list, which includes `.md` and `.txt` as well as code ([cli.py L123][nudges]); silent under `graphify-out/` or outside the project; says "may be STALE" when the file is newer than the graph and its hash differs.
- **`hook-guard compact`** (SessionStart after compaction) acts only for `source=compact`: it resets the budget and restates the graph in one line ([install.py L609][inst-compact]: "resets it … and restates the graph in one line").
- **Budget:** "the first nudge always fires"; then none while a query ran in the last 30 minutes; "at most GRAPHIFY_HOOK_NUDGE_CAP nudges (default 5)", counted per session and per subagent ([cli.py L1170][nudge]). Opus measured 7 identical calls in one session: 548 bytes, then 0, 0, 0, 0, 0, 0.
- **It fails open.** [cli.py L1561][failopen]: "Fails open everywhere: any error, or a non-matching tool call, prints nothing." Opus ran a search call in a folder with no `graphify-out/`: nothing printed, exit 0. None of these commands rebuild the graph.
- **`hook-check`** exits 0 and prints nothing, always ([cli.py L3548][hookcheck]).
- Sol ran each one directly with `subprocess.run(['graphify','hook-guard', KIND], input=json.dumps(PAYLOAD), text=True, capture_output=True)`, real graph, made-up session IDs; exit 0 every time:

  | Kind and input | Output |
  |---|---|
  | search: Bash `rg UNDO_MS src/components` | `"hookEventName":"PreToolUse"` and "this project has a knowledge graph" |
  | search: Bash `git status --short` | `''` (empty) |
  | read: Read `src/components/search-bar/SearchBar.tsx` | "Start with: `graphify explain … SearchBar.tsx`" and `SearchBar() … L127` |
  | compact: SessionStart, source compact | `"hookEventName":"SessionStart"` and "show which files and lines matter" |
  | `graphify hook-check`, stdin `{}` | stdout `''`, stderr `''`, exit 0 |

- **Speed.** PR #381 says each hook call takes "about 60 ms"; the source says "~170ms warm"; Opus measured one read-hook call at 0.09 s.

## 2. What the authors recommend, and what we have

### Claude Code

- **Install:** `uv tool install graphifyy`, then `graphify install --platform claude`, or with `--project` for a repo-local setup ([Claude Code page][cc], [as Markdown][cc-md]). [PyPI][pypi] says `graphify install` detects the assistant and registers the skill. `graphify claude install` "write[s] graphify section to CLAUDE.md + PreToolUse hook" (help) and also the SessionStart compact hook ([install.py L2351][inst-hook]). Both pages document `--project --platform …` for a repo-local install, and `install --help` documents `--project` and `--strict`. The CLI also has `graphify claude install`, `graphify codex install` and `graphify hook install` for instruction and hook wiring.
- **Ours matches.** [`.claude/settings.json`](../../.claude/settings.json) has three `hook-guard` registrations covering four tool names: `Bash|Grep` to `search`, `Read|Glob` to `read`, and SessionStart matcher `compact` ([install.py L567][inst-claude]: "Matchers are 'Bash|Grep' and 'Read|Glob'"). Each has a 10-second timeout. That is what "four reminders" referred to; there are three hooks, not four. They use the absolute path `/home/lcb-claude/.local/bin/graphify`: a non-`--project` install writes that, a `--project` one writes bare `graphify` because "that config gets committed" (Opus). [Anthropic's hooks reference][cc-hooks] lists `.claude/settings.json` as project settings and `compact` as a SessionStart source (Sol). `CLAUDE.md`'s section was the installer's text with two lines changed or added: the Stop hook replaced "run `graphify update .`", and the fresh-worktree and Codex delegation lines were added (Opus).
- **Strict mode** (`--strict`: one denied Read or Grep a session until a query) is off. Both advise keeping it off: Opus because builders' first reads are usually files the brief names, Sol because exact search is often the right tool.

### Codex

- **Install:** `graphify install --platform codex`; "The integration installs the Graphify skill and AGENTS.md instructions. The current installer also supports Codex hook integration" ([Codex page][codex], [as Markdown][codex-md]). The README sorts Codex under "Instruction-file platforms (Codex, OpenCode, Cursor, etc.): persistent instruction files (`AGENTS.md`, …) provide the same query-first guidance".
- **`AGENTS.md` carried the installer's text unchanged** ([always_on/agents-md.md][agentsmd]). Opus: every one of the 14 Codex sessions in the window holds it ("Dirty graphify-out/ files are expected …"), so Codex does get it.
- **The hook is deliberately inert.** [cli.py L3548][hookcheck]: "Keep this as a cross-platform no-op so installed hooks never break Bash tool calls. Graph guidance reaches the agent via AGENTS.md / skill instead." `_install_codex_hook` prints "intentional no-op". Our `.codex/hooks.json` ([at `dd8fb1a`][codex-hooks], which the spec deletes) matched it exactly. [OpenAI's hook docs][openai-hooks] say hooks are found "next to active config layers", including `<repo>/.codex/hooks.json`, with canonical tool name `Bash` (Sol). Whether Codex ran it is unknown (see "Not verified"); it does nothing either way. A `graphify codex install` would add it back.
- **Codex's full build** "need[s] `multi_agent = true` under `[features]` in `~/.codex/config.toml`" (README); ours doesn't set it (Opus). It matters only for the agent-session build, which we don't use: the reading runs through the API backend.
- Our end-of-turn hook is registered for Claude only. Codex must refresh by hand after edits and branch changes (Sol).

### Our end-of-turn refresh

[`graph-update.mjs`](../../.claude/hooks/graph-update.mjs) is ours, not Graphify's. Sol read it: it compares HEAD plus NUL-separated `git status`, and file times, against `graph-update.state`; runs `graphify update .` from the session's git root with a 50-second SIGKILL cutoff and hidden output; "It never keeps a turn from ending and never prints." It remembers a success, leaves a failure unremembered, skips graph output, and doesn't change `graph.json`'s date. [PR #397][pr397] said it went by dates; [#399][pr399] replaced that (both read with `gh pr view <n> --json title,body`): "It now remembers the checkout its last update covered and updates when that differs", and the code matches #399. It refreshes structure, not a model's reading, and a failure is invisible. Opus timed an update at 3.8 to 6.3 s.

### Worktrees and Graphify's git hooks

Both read the same guard. Graphify's git hooks skip linked worktrees on purpose: "Skip the rebuild inside a linked worktree" … "the canonical graphify-out/ belongs to the primary checkout, so rebuilding from a worktree is wasteful, writes a rogue delta-only graph …" ([hooks.py L395][wt-guard], [L397][wt-guard-sol]). The check compares `git-dir` with `git-common-dir` and exits 0 when they differ. All four installed hooks in the shared `.git/hooks/` (post-commit, post-checkout, post-merge, post-rewrite) contain it, which confirms `CLAUDE.local.md`'s note, and they don't refresh the main graph on a worktree's behalf. The docs: "No rebuild runs mid-rebase, in a linked `git worktree`" ([keep-the-graph-fresh][fresh]) and "Use a different [`GRAPHIFY_OUT`] per git worktree" ([environment variables][env]). We do that by folder: each worktree has its own `graphify-out/`. [PR #381][pr381] (read with `gh pr view 381 --json title,body`) records `simple-git-hooks.preserveUnused` for all four hooks and the local-first choice: "each checkout builds its own: `graphify update .`, ~6 s." So a worktree needs its own first graph before its first lookup. One Codex session's first query got "graph file not found" (§4).

### Committed or ignored, merge driver, `watch`, MCP

- **Committed or ignored.** The authors' team recipe: "To share a code graph with your team, commit `graphify-out/graph.json` and let git merge it with Graphify's union merge driver", and "Only graphify-out/graph.json. The rest is rebuilt locally" ([shared-team-graph][team]). It uses a pre-commit rebuild and `PYTHONHASHSEED=0`, and warns that post-commit rebuilds leave uncommitted changes. The installed skill's last step also allows adding `graphify-out/` to `.gitignore`. Ours is ignored ([`.gitignore`](../../.gitignore): "rebuilt in each checkout with `graphify update .`"). Both advise keeping it so: a build is cheap, and committing would rewrite a 3.2 MB file in every PR (Opus). Sol: reconsider sharing only if the paid reading made it worthwhile. **Since then:** the reading is shared by copying its cache, not by committing the graph.
- **Merge driver.** Help: it "union-merge[s] two graph.json files"; `hook install` registers it and [`.gitattributes`](../../.gitattributes) selects it. Its line is kept so `graphify hook status` doesn't report it missing (PR #381), and because `hook install` writes it back, as an untracked file, when it is missing (LOC-65, Nov 27, 2026). A union merge is a merge aid, not a substitute for rebuilding in each checkout (Sol). The "committed graph" lines in `CLAUDE.md` and `AGENTS.md` described a graph we don't track (Sol); the spec removes them.
- **`watch`** "rebuild[s] the graph on code changes" (help) and needs the `watch` extra, not installed (Opus). For a non-code change it "write[s] a needs_update flag and notifies the user" ([watch.py L3606][watch-flag]), so it doesn't pay for a doc reading on its own; and it is a long-running process, unlike our bounded refresh (Sol).
- **MCP.** Use it "when your client supports MCP but not skills, or when several people or agents should read one graph" ([mcp-server][mcp]); neither is our case. `graphify-mcp` needs the `mcp` extra (not installed) and "an absolute path" to one `graph.json`, so one server would answer from the wrong worktree (Opus). The bundled reference (Codex skill's `references/exports.md`) lists its tools: `query_graph`, `get_node`, `get_neighbors`, `get_community`, `god_nodes`, `graph_stats`, `shortest_path`, using the absolute uv interpreter and graph path. `get_node` and `get_neighbors` are narrower than the CLI's `query`, and `serve.py` shares the CLI's query code (Sol). The hosted "claude.ai Graphify" connector (listed in Opus's session, not signed in), and the Codex page's hosted MCP, answer from Graphify's own indexed copy of the repo, a different graph again. The docs don't say which graph one long-lived server should pick across worktrees, so adopting it would mean naming one; no local Graphify MCP tool was exposed in Sol's session. Opus said skip; Sol said defer until a measured need. Decided: skip.

### Ignore files (Sol)

No root `.graphifyignore` or `.graphifyrc` was present. [detect.py L1635][detect-ignore]: `.gitignore` is read first, `.graphifyignore` last, and later rules can override earlier ones within parent exclusions; git's info and global excludes and fixed skip folders also count. The ignored output folder works as intended: generated worktrees and output stay out of the corpus. A custom ignore could cut noise, but the undo miss is a ranking problem, so don't exclude tools or tests without checking the callers lost.

## 3. Does it find the right files here?

Both ran lookups in a fresh worktree's graph (3,869 nodes). Their methods differed:

- **Opus:** 21 lookups, each against the worktree's graph (code plus doc headings) and a copy of the main checkout's (code only, 3,235 nodes), with `--graph` and default settings. "First screen" is the first **40** lines. `rg` is `rg -n -F "<word>"` with the word a person would already need to know. Scripts and raw output were in the session scratchpad, not kept.
- **Sol:** 14 commands through Python `subprocess.run(['graphify', …], capture_output=True, text=True)`; bytes are `len((stdout+stderr).encode('utf-8'))`, not tokens. "First screen" is the first **24** lines. Each answer was checked with `rg -n` against the named source; a right file is not a right explanation. Raw output was under `/tmp/graphify-sol/`. All exited 0.

### Opus's lookups

| # | Lookup | Right file | Graph result | Graph bytes | `rg` |
|---|---|---|---|---|---|
| NL1 | query "where is the search bar's undo timer handled" | `SearchBar.tsx` | **Miss.** Start nodes `undo()` (motion inspector), `bar()`, `search()`, `timers.mjs` | 6,551 | `UNDO_MS`: 1 file, 130 B |
| NL2 | query "how does the nightly Scryfall import write printings" | `src/db/scryfall.ts` | **Partly.** Names `importScryfall()` and `scryfall/import.ts` at the top; `db/scryfall.ts` only at line 60 | 6,624 | `stagePrintings`: 3 files, 579 B |
| NL3 | query "where is shop stock written" | `src/db/stock.ts` | **Hit**, line 5 (`ShopStock`) | 6,642 | `writeShopStock`: 4 files, 737 B |
| NL4 | query "how are MTGJSON prices imported" | `src/lib/mtgjson/import.ts` | **Hit**, line 7 | 6,550 | 3 files, 479 B |
| NL5 | query "where is the User-Agent header for Scryfall requests set" | `src/lib/http-client.ts` | **Hit**, line 5 (`userAgent`) | 6,576 | `User-Agent`: 22 files, 39,536 B |
| NL6 | query "what stops a Bash command from merging a pull request" | `.claude/hooks/bash-guard.mjs` | **Hit**, line 6 | 6,605 | "pr merge" doesn't reach that file |
| NL7 | query "how does the search engine choose which printing of a card to show" | `src/db/search/engine.ts` | **Hit with noise**, line 8; first start node is the motion inspector's `Engine` | 6,591 | `representativeOrder`: 3 files, 730 B |
| NL8 | query "how does the Stop hook decide the code graph is stale" | `.claude/hooks/graph-update.mjs` | **Hit**, line 4 (`stale()`) | 6,588 | `.claude/` is hidden from plain `rg` |
| S1 | explain `importScryfall` | `src/lib/scryfall/import.ts` | **Hit**: callers and callees with lines | 731 | 4 files, 708 B |
| S2 | explain `findCards` | `src/db/search/engine.ts` | **Hit** | 960 | 1 file, 126 B |
| S3 | path `importScryfall` `stagePrintings` | the chain | **Hit**: `importScryfall() --calls--> scryfallSource() --calls--> stagePrintings()` | 208 | needs two searches |
| S4 | affected `runPrReady` | callers | **Partly**: 25 test files; not the file's own command-line entry at `pr-ready.ts:136` (top-level code is not a node) | 1,827 | 2 files, 355 B |
| S5 | affected `findCards` | callers | **Hit**: `search()` and test helpers (depth 2 mixes direct and indirect) | 2,514 | 1 file, 126 B |
| S6 | path `SearchBar` `findCards` | through the search route | **Miss**: "No directed path found"; `--undirected` gives a 6-hop route through `react` and `package.json`, which means nothing | 120 | n/a |
| E1 | query "UNDO_MS" | `SearchBar.tsx` | **Miss** (a constant inside a file is not a node) | 6,471 | 1 file, 130 B |
| E2 | query "LCB_GRAPHIFY_CUTOFF_MS" | `graph-update.mjs` | **Miss** | 6,486 | 2 files with `--hidden` |
| E3 | query "pg_trgm" | `src/db/search/names.ts`, `schema.ts` | **Miss** (starts at ADR 153 and the motion inspector) | 8,764 | 6 files, 1,385 B |
| E4 | query "Filters cleared" | `SearchBar.tsx` | **Partly**: `filters.ts` in the same folder; the file at line 8 | 16,285 | 4 files, 5,077 B |
| E5 | query "Beledros" | `docs/research/scryfall-search.md` | **Worktree: hit**, line 2 (a heading). **Main: "No matching nodes found."**, exit 4 | 5,109 / 25 | 3 files, 2,939 B |
| D1 | query "which ADR decided Scryfall search syntax at launch" | [ADR 55](../adr/0055-scryfall-search-syntax-at-launch.md) | **Worktree: hit**, line 6. **Main: miss** | 6,670 | 1 file, 111 B |
| D2 | query "Greptile review decision docs" | [ADR 78](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0078-greptile-reviews-every-push-to-the-draft-build-pr.md) (removed Nov 18, 2026) or the Greptile note | **Worktree: hit**, [ADR 78](https://github.com/Local-Cardboard/localcardboard/blob/fc5522104317a55f8b09d09f59481da859c0700c/docs/adr/0078-greptile-reviews-every-push-to-the-draft-build-pr.md) at line 6. **Main: miss** | 6,572 | 42 files, 41,047 B |

**Opus's tally.** Plain words, "where is it": 6 hits, 1 partial, 1 miss of 8, the same in both graphs. Named-symbol structure: 4 hits, 1 partial, 1 miss of 6. Exact text in code: 0 hits, 1 partial, 3 misses of 4; the doc phrase (E5) was found only with headings. Doc questions: found only in the graph with headings.

### Sol's lookups

| # | Command after `graphify` | Bytes | Right file on the first screen? Checked with `rg` |
|---|---|---:|---|
| 1 | `query "where is the search bar's undo timer handled"` | 6,551 | **No.** Starts `undo()` in `src/dev/motion-inspector/replay.ts`; `rg -n -e UNDO_MS -e setTimeout` in SearchBar.tsx finds the timer at 183 to 188. |
| 2 | `query "how does the nightly Scryfall import write printings"` | 6,624 | **Yes.** `src/lib/scryfall/import.ts`, `printings.ts`, `src/imports/scryfall.ts`; `rg -n importScryfall src` finds the entry at import.ts:94 and the importer at :51. Doesn't itself show the SQL write. |
| 3 | `query "where are shop API keys checked"` | 6,512 | **Premise unverified.** Starts at the motion inspector's `keys`, a shop file and the Scryfall API. `rg -n -i -e api.key -e apikey -e bearer src` finds no such checker. Not scored. |
| 4 | `query "where is search pagination implemented"` | 6,504 | **Yes.** `src/db/search/engine.ts`; `rg -n -e LIMIT -e OFFSET` there finds line 602. |
| 5 | `explain importScryfall` | 731 | **Yes.** `Source: src/lib/scryfall/import.ts L94`; `rg -n importScryfall src` agrees. |
| 6 | `explain findCards` | 960 | **Yes.** `Source: src/db/search/engine.ts L569`; `rg -n findCards src` agrees. |
| 7 | `affected runPrReady` | 1,827 | **Yes, dependents.** `test/pr-check/stand-in.ts:L255` and several pr-check tests; `rg -n runPrReady src test` confirms. It doesn't list the defining file itself. |
| 8 | `path importScryfall ImportSource` | 179 | **Yes, a structural link.** `importScryfall() <--contains-- scryfall/import.ts --imports--> ImportSource`; `rg -n ImportSource src/lib/scryfall/import.ts` confirms the import. File membership plus import, not two calls. |
| 9 | `query UNDO_DELAY_MS` | 6,471 | **A negative control.** Not in the source (`rg -n UNDO_DELAY_MS src` finds nothing); the graph returns `undo()`, `ms()`, `undo` instead of saying so. Not scored. |
| 10 | `query runPrReady` | 24,580 | **Yes.** `src/tools/pr-ready.ts L92`; `rg -n runPrReady src/tools/pr-ready.ts` agrees. Very large next to `affected`. |
| 11 | `query findCards` | 8,526 | **Yes.** `src/db/search/engine.ts L569`; the same `rg -n findCards src` check as #6. |
| 12 | `query "Never scrape TCGplayer"` | 18,243 | **No.** Starts `never()` in boot.tsx, `tcgplayerId`, a Greptile heading; `rg -n 'Never scrape TCGplayer' CLAUDE.md` finds the hard rule at line 42. |
| 13 | `query UNDO_MS` | 6,471 | **No**, a real identifier. Same wrong starts as #9; `rg -n UNDO_MS src/components/search-bar/SearchBar.tsx` finds lines 80 and 188. |
| 14 | `query "where is Scryfall HTTP rate limiting handled"` | 6,585 | **Yes.** `src/lib/http-client.ts` leads; `rg -n -i -e rate -e interval -e sleep src/lib/http-client.ts` finds the spacing rule at 59 to 61 and the rate-limit retry at 94 to 95. |

**Sol's reading.** Twelve real tasks, with #3 and #9 left out of any score. Good with unique functions and nearby calls and imports; can find broad areas when the words match names; poor at prose and at constants that aren't nodes. A successful exit only means some nodes were found (#12).

### Where they ran the same lookup

| Lookup | Opus | Sol | Bytes |
|---|---|---|---|
| "where is the search bar's undo timer handled" | Miss | No | 6,551 both |
| "how does the nightly Scryfall import write printings" | **Partly**: took `src/db/scryfall.ts` (where printings are written) as the right file | **Yes**: took the import entry `src/lib/scryfall/import.ts` as right, noting the SQL write isn't shown | 6,624 both |
| explain `importScryfall` | Hit | Yes | 731 both |
| explain `findCards` | Hit | Yes | 960 both |
| affected `runPrReady` | **Partly**: misses the command-line entry at `pr-ready.ts:136` | **Yes**: the dependents are right | 1,827 both |
| affected `findCards` | Hit | Yes (in the knobs table) | 2,514 both |
| query `UNDO_MS` | Miss | No | 6,471 both |

The outputs were identical; the two differed only in what they counted as the answer.

### Knobs tried on the misses

| Who | Experiment | Result |
|---|---|---|
| Opus | `--seed src/components/search-bar/SearchBar.tsx` on NL1 | Fixed: start "(given): ['SearchBar.tsx']", but you have to know the file |
| Opus | "SearchBar undo" instead of NL1's words | `SearchBar()` among the start nodes: the words must match code names |
| Opus | `--context calls` on NL2 | `stagePrintings()` (in `db/scryfall.ts`) up to line 21 |
| Opus | `--depth 1 --budget 400` on NL1 | 1,699 B, still wrong |
| Opus | `.graphifyrc` with `query_budget=600`, `query_depth=1` (on a copy) | Answers 2.5 to 4.3 KB; NL3, NL4, NL5 and NL8 still named the right file in the first lines. Worth trying if answer size matters |
| Opus | `--undirected` on S6 | A route, but a meaningless one |
| Sol | #1 plus `--budget 12000` | 187,064 B; "all 402 nodes and 1360 edges shown (~62189 tokens …)"; still no SearchBar.tsx in the first 24 lines |
| Sol | #1 plus `--depth 6` | 6,504 B; "3174 nodes found", "showing 66"; still wrong. Depth widens the walk, not the understanding |
| Sol | `query "undo timer" --seed src/components/search-bar/SearchBar.tsx --depth 1 --budget 1000` | 8,593 B; right file at once, but needs its name; still over budget |
| Sol | `query runPrReady --context call --depth 1 --budget 1000` | 1,487 B, "8 nodes found", down from 24,580 |
| Sol | `affected importScryfall` | 507 B; `imports/scryfall.ts [imports] … L27` |
| Sol | `affected findCards` | 2,514 B; `search() [calls] … L231` |
| Sol | Graph copied to `/tmp/graphify-sol/rc-test/`, `.graphifyrc` with `query_budget=400`, `query_depth=1`, `query findCards --graph /tmp/graphify-sol/rc-test/graphify-out/graph.json` | 3,618 B; "BFS depth=1", "requested ~400-token budget": the config is read beside the chosen graph, but the budget is still soft |

**Why the misses** (both). The graph holds declarations and imports, nothing inside them: no constants inside a component, no timers, no strings, no CSS (9 files skipped), no SQL (52 files skipped without `graphifyy[sql]`). Calls through an HTTP route or a CSS class leave no edge. Graphify's docs give the same split: "Use Graphify for code structure, callers, dependencies and the impact of a change. Use grep for exact strings, such as error messages or config keys" ([llms.txt][llms]).

**What to use when** (Sol, from these tests): `explain` for a known symbol, `affected` for dependents, a small `query --context call --depth 1` for a call chain. After one miss, use `rg`, then an explicit seed. Don't raise depth or budget on every miss.

**On size** (Opus). A `query` answer is about 6.5 KB whatever the question; `explain`, `path` and `affected` were 0.1 to 2.5 KB. When you know the word, `rg` was usually smaller (0.1 to 5 KB); when the word is common (`User-Agent`, `Greptile`) it was 39 to 41 KB.

## 4. Use so far

### Claude (Opus; this project's sessions and their subagents)

- **27 lookups returned graph output, all `graphify query`.** No `explain`, `path` or `affected`. 11 more commands only mentioned `graphify query` (text in briefs and PR bodies, such as the `"<task question>"` line).
- **369 code searches** (`rg` or `grep` at the start of a command, aimed at repo files), not counting greps over other output or logs. 272 Read calls and 560 Bash file prints (`cat`, `sed -n` …).
- **Where:** 26 of the 27 lookups were in main-checkout sessions, one in a subagent. **None of the 8 worktree sessions** (builders and reviewers) ran a lookup. All 8 ran `graphify update .` as `CLAUDE.md` said (5 show its output), and between them made 10 code searches. The reminder hooks fired in 8 worktree sessions and 24 main-checkout sessions.
- **Subagent briefs:** 4 of 9 Agent prompts passed on the "run `graphify query` first" rule.
- No session loaded the Graphify skill itself, so its 50 KB of instructions cost nothing.

Ten of the lookups, and what the session did in its next five tool calls:

| When (Chicago, Nov 13) | Query | First repo file opened | Graph named it? | Searched again? |
|---|---|---|---|---|
| 07:23 | "advanced search icon sliders prototype" | `advanced-search/variants.tsx` | yes | yes, 2 greps |
| 08:29 | "advanced search icon card funnel prototype" | `advanced-search/cards.tsx` | yes | no |
| 09:41 | "search bar clear button icon slot" | `search-bar/SearchBar.tsx` | yes | yes, 2 |
| 10:42 | "search icon shuffle keyframes SearchIcon" | `search-bar/SearchIcon.tsx` | yes | no (read the CSS file next) |
| 11:53 | "open arrow icon placeholder search bar" | `SearchBar.tsx` | yes | yes, 2 |
| 12:17 | "open arrow chevron ledger line SearchBar" | `SearchBar.tsx` | yes | no |
| 12:59 | "search bar placeholder text animation input text" | `search-bar/` (grep) | no | yes, 3 |
| 14:27 | "search bar ledger drawer panel line open close" | `search-bar.module.css` | no (CSS isn't in the graph) | yes, 3 |
| 18:11 | "motion-inspector-check sections filter environment variables" | `motion-inspector-check.mjs` | no (same folder) | yes, 1 |
| 20:29 | "which model builds and reviews tickets, sol review" | `docs/agents/models.md` (since deleted) | no (main's graph had no docs) | yes, 1 |

When the answer was a `.tsx` file, Claude usually went straight there; when it was CSS or a doc, it searched by hand. 21 of the 27 lookups were followed by a code search within five calls.

### Codex (both counted; the counts differ)

- **Opus:** 14 sessions. The logs record each command and its output, so a run can be told from a mention: **11 lookups returned graph output, 1 more returned none; 14 file searches; 4 updates.**
- **Sol:** streamed all 83 JSONL files in `~/.codex/sessions/` (UTC `2026-11-13T01:30:00Z` to `2026-11-14T03:00:00Z`), reading only `response_item` call and output records, no full transcripts. Most calls there are a `custom_tool_call` named `exec` holding a literal `tools.exec_command({cmd:…})`, so counting `function_call` alone gives zero. It parsed the command literals with Graphify's own [`_bash_commands`][bashcmds] ("A word in prose, a quoted argument or a heredoc body is never yielded as a command"), required a matching result, and checked `if`/`else` arms against their output so an arm that didn't run wasn't counted (script: `/tmp/graphify-sol/audit.py`). **15 direct Graphify commands in 12 sessions: 14 queries (13 answers, one missing-graph failure) and 1 update; 15 `rg`, zero `grep`.** The conditional `update` arms didn't run: their results had query headers but no "Updating code graph" banner. Calls inside Python or Node scripts, git hooks or variables can't be counted this way.
- **Why they differ:** Sol's parser dropped `update` arms that didn't run, which likely explains its 1 update against Opus's 4. Opus counted 12 queries (11 plus 1 with no output) and 14 file searches in 14 sessions; Sol counted 14 queries and 15 `rg` in 12 of 83 session files. Neither note says which sessions account for the gap. Sol left its own research batch out; Opus left out its own session.
- **The queries were the "task question"** (Opus), for example "Review ticket #389 PR #397 changes since c1afca5 to graph-update hook, tests, and merged settings; assess cutoff, update timestamp, sy…". The start nodes then included `'TICKET'`, `'Review'`, `'roundValue()'` and `'.updateSweepLoop()'`, and the answers found 255 to 1,301 nodes, all cut to the budget. Design-work queries ("search bar ledger popover notice reduced motion snap toggled") did better.
- **Three sessions, with outcomes** (Sol):
  - Nov 12 21:36, session `rollout-2026-11-12T21-36-00-01a1d2f9-…`: the query named `.claude/hooks/graph-update.mjs` and `test/graph-update.test.ts` first ("416 nodes found", "showing 71"); the next command was `cat .claude/hooks/graph-update.mjs test/graph-update.test.ts .claude/settings.json`. The brief or diff could also have named them; the logs don't prove the graph caused it.
  - Nov 13 12:27 to 12:28, session `rollout-2026-11-13T12-27-29-01a1d62a-…`: the first query returned "graph file not found"; it ran `graphify update .` and retried, which named `chromium.mjs` among many distractions; it queried again with file names: "1301 nodes found", "showing 68".
  - Nov 13 20:08 to 20:09, session `rollout-2026-11-13T20-08-28-01a1d7d0-…`: the query named `typing.ts` and `Harness.tsx`, which it then opened with `nl -ba src/app/prototypes/search-bar/Harness.tsx` and `nl -ba src/app/prototypes/search-bar/typing.ts`; it also ran `rg` on DESIGN.md and the standards, then read SearchBar source. The graph oriented it; normal checks followed.
- No `explain`, `path` or `affected` was run by Codex either. The counts show use, not whether it saved anything.

## 5. What the token-saving claims mean

- The [README][readme] advertises "Cut agent token spend by 80%" for **Graphify Cloud**, the hosted product. [PyPI][pypi] calls local querying a graph walk without embeddings. The headline doesn't apply here (Sol).
- **The benchmark compares against reading everything.** [benchmark.py][benchmark]: "measures how much context graphify saves vs naive full-corpus approach." It turns words into tokens as `words * 100 // 75` (or guesses corpus words as `number_of_nodes * 50`), counts answer tokens as `len(text) // 4`, runs five stock questions at depth 3, ignores no-match answers, and divides corpus tokens by the average answer (Sol). It doesn't score whether the answer is right, count later reads, or include build and reminder costs, and no agent reads the whole repo.
- Opus ran `graphify benchmark` here: "208.8x fewer tokens per query", against "Corpus: 193,600 words → ~258,133 tokens (naive)". Sol applied the formula to the report's 547,464 words: **729,952 naive tokens**. The corpus sizes differ because the benchmark's run counted 193,600 words and the report counts 547,464 (code included).
- **BENCHMARKS.md:** Opus read it at the tag: 6 graded questions on one repository, 82.0% against a "grep/read baseline 70.8%". Sol got a 404 from its raw URL and used the installed benchmark source instead.
- No measured token saving exists for this repo (both). One answer can be tiny or huge: Sol's 179-byte `path` against its 187,064-byte query.

## 6. Docs in the graph: headings free, the model's reading paid

- **The free path works.** `update` adds every doc's title, headings and links with no model (§1), and they refresh on the next `update`. Opus's doc questions in §3 were answered from headings alone. Sol: this is an outline; a body sentence like "Never scrape TCGplayer" isn't found, and the free graph is not an understanding of the decisions.
- **The corpus.** Opus: 123 tracked `.md` files, 186,008 words, 8,726 lines, 1.23 MB (`wc` over `git ls-files '*.md'`); 127,560 of the words are in `docs/research/`; the report's "~547,464 words" counts code too. Sol ran a read-only `detect(Path.cwd())` in the uv environment ([detect.py, `detect`][detect]) and counted words with `sum(len(Path(f).read_text(errors='replace').split()) …)` over `.md/.mdx/.txt/.rst` per category, before its note existed:

  ```text
  CORPUS 671 547464
  code 549 text words 0
  document 122 text words 186837
  paper 0 text words 0
  image 0 text words 0
  video 0 text words 0
  ```

  So charging for all 547k words would overstate a docs pass: most are code, parsed free. The first `update` read 670 of the 671 inputs.
- **The estimates.** Opus: about 310,000 tokens at 4 characters a token, plus the 9.3 KB extraction spec (about 2,300 tokens) for each of about 6 helpers, sized by the skill's "`ceil(uncached_non_code_files / 22)` (chunk size is 20-25 files, capped at ~6000 total lines)" ([skill.md L214][skill-b]); the skill guesses "~45s per agent batch". Sol: 249,116 input tokens from 186,837 document words at Graphify's 4/3 words-to-tokens rule, before prompts, rereads, output, retries or names; at least six chunks, more if the line cap bites. [llm.py L3444][llm-cost] ("Estimate USD cost for a given token count using published pricing") has a bundled price table, not checked against providers: Claude $3 in and $15 out per million, Gemini $0.50 and $3. With an assumed 25,000 to 100,000 output tokens that is about **$1.12 to $2.25 on Claude**, or **$0.20 to $0.42 on Gemini**. The skill's own agent-session path spends the assistant's allowance, which those dollar figures don't predict. **Corrected:** the real run took 537,007 in and 145,405 out (see "Measured when it was built").
- **The agent-session path** (Opus). With no Gemini key it runs on the Claude subscription: "the host agent itself is the LLM" ([skill.md L165][skill-extract]). Opus wrote that only a Claude session can refresh it, and that each worktree would need its own model build because `graphify-out/` isn't committed. **Corrected:** the API backend runs headless, and a worktree copies the main checkout's saved reading for free (see "Measured when it was built").
- **What goes stale.** Both read the same passage: a doc with model nodes is "never re-quick-scanned" ([watch.py L2545][semdoc]), and "`graphify update .`, the git hooks and `graphify watch` never call a model" ([honest-token-savings][savings]). The reconciliation code keeps semantic edges until "a semantic re-extraction supersedes them" (Sol). So after a doc changes, `update` alone keeps its old reading. Unchanged docs are cached by content. Measured tonight: a changed doc keeps its old reading, a new doc gets headings only, a deleted doc's nodes go.
- **Retries and cost records** (Sol). Codex skill Step 9: "Only stamp semantic files … that ACTUALLY produced output", so failed or partial work stays eligible for retry. `cost.json` sums reported tokens; it is not an invoice.
- **The wiki** is an explicit `graphify export wiki` or `--wiki` export (Codex skill's `references/exports.md`: "Only run this step if --wiki was explicitly given"). Updating `graph.json` doesn't regenerate an old wiki, and no wiki exists in the main checkout, so the rule to use one never applies (Sol).

## 7. Keep, change or drop: the two recommendations side by side

| Item | Opus | Sol | Decided |
|---|---|---|---|
| Claude `search` reminder (Bash, Grep) | Keep | Keep soft; no strict denial | Keep |
| Claude `read` reminder (Read, Glob) | Keep | Keep soft: its probe named the right SearchBar symbol and line | Keep |
| Claude `compact` reminder | Keep | Keep | Keep |
| End-of-turn refresh | Keep: the only refresh in a worktree | Keep, and say it is structural only; a silent failure means checking or updating by hand if results look wrong | Keep |
| Codex `hook-check` | Drop (no effect either way) | Drop as useful setup; don't claim it enforces anything | Dropped |
| Rule text | Ask Codex for a few code names, not the "task question"; say when to grep (exact text, constants, CSS, SQL, migrations); add `CLAUDE.md`'s fresh-worktree line to `AGENTS.md`. A reinstall drops hand edits (PR #381) | Allow `rg` at once for exact text and after one miss; add the missing-graph first step and a refresh after branch or reset changes to `AGENTS.md`; drop "Read raw files only for lines the graph … located", which hides constants and SQL; don't imply the docs are understood; say the committed-graph text is conditional. Proposed wording: "Use the graph for code structure and unfamiliar relationships. Use `rg` for exact text. If graph evidence is absent, stale or irrelevant, search and read the source directly; verify cited lines before relying on them." | The rule in "What was decided", once, in `AGENTS.md` |
| Graph committed or ignored | Keep ignored | Keep ignored; reconsider if paying for a reading | Ignored; the reading is shared by copying its cache |
| Main checkout's code-only graph | Change: remove the setting and run `update` | Noted that code-only opts out of headings | Rebuilt with `extract`; `update` alone wasn't enough (measured) |
| First step in a worktree | Keep `graphify update .` (6.3 s): the reminder hooks stay silent until a graph exists, and the end-of-turn hook builds one only when the first turn ends | Keep and add for every agent: `update`, then a focused `explain` or `query` | The builder brief's order: copy the reading, `extract`, change branch, `npm ci`, `update` |
| `affected` in review briefs | Not a rule; fine as an optional "who calls this exported function" | Add as a suggestion, naming the symbol, with source checks; "No affected nodes" is not proof | Optional, never proof |
| Community labels | Skip: no agent used them in 27 lookups | Keep free fallback names; defer model names | No model names |
| MCP server | Skip | Defer until a measured need | Skip |
| Docs read by a model | Not worth it | No verdict; warned the free graph isn't understanding | Read once, from Ronny's API credits |
| Strict mode | Not recommended | Don't enable | Off |

## Not verified

From Opus's note:

- Whether Codex loads `.codex/hooks.json` (not checked in OpenAI's docs; moot, since the command does nothing). Sol found the documented location but not whether it ran.
- The usage counts rest on pattern-matching shell commands; a `grep` inside a longer script may be missed or miscounted. The ten-lookup table looked only at the next five tool calls.
- Graphify's README (default branch, and at v0.9.108) says queries are "logged to `~/.cache/graphify-queries.log`" by default; the source says the log is "Opt-in only (#1797)" ([querylog.py][qlog]), and the docs agree: "Query logging is off unless you turn it on". `~/.cache/graphify-queries.log` doesn't exist here, so the counts came from transcripts.
- The hook's speed: PR #381 says "about 60 ms", the source "~170ms warm", one call measured 0.09 s.
- **Settled tonight:** "Token counts for the full build's output and per-helper overhead". The API run reported 537,007 in and 145,405 out; it used no helpers.

From Sol's note:

- Automatic delivery of Claude's hooks, and whether the no-op Codex hook was called in a T3 session. Running them by hand shows their output, not that the host calls them. Since `hook-check` is `sys.exit(0)` with no log, state or output, its silence proves nothing.
- How complete the graph is, what the missing SQL parser costs downstream, and recall beyond these small test sets. The extraction warnings rule out claims of completeness.
- Why the first reading was billed $4.55 when Graphify estimated $3.79 and the list price gives $2.53. The orchestrator can't see Ronny's console, so it can't say which requests or prices made up the charge.
- Net tokens saved against targeted search, or whether a source read was caused by the graph's answer. The benchmark and session records don't answer that.
- The Codex integration page first failed in the web tool, then was read in full with `curl -fLsS https://docs.graphify.com/integrations/codex.md`; the MCP page fetch failed, so its local setup claims cite the bundled docs and source. No private project or owner names were sent in public-site queries.
- **Settled tonight:** "a paid full build" and its duration (run, 7 min 53 s), and "semantic freshness after such a build" (a changed doc keeps its old reading until the main checkout's reading is refreshed; a refresh after a merge is not yet run).

[inst-claude]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/install.py#L567
[inst-compact]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/install.py#L609
[inst-hook]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/install.py#L2351
[nudge]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/cli.py#L1170
[nudges]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/cli.py#L33
[failopen]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/cli.py#L1561
[hookcheck]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/cli.py#L3548
[bashcmds]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/cli.py
[wt-guard]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/hooks.py#L395
[wt-guard-sol]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/hooks.py#L397
[codeonly]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/watch.py#L204
[buildcfg]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/watch.py#L142
[semdoc]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/watch.py#L2545
[semdoc-sol]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/watch.py#L2522
[watch-flag]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/watch.py#L3606
[detect]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/detect.py#L48
[detect-ignore]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/detect.py#L1635
[markdown]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/extractors/markdown.py
[split]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/serve.py#L369
[score]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/serve.py#L391
[seeds]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/serve.py#L983
[demote]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/serve.py#L707
[render]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/serve.py#L1354
[traverse]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/serve.py#L1671
[serve]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/serve.py
[affected]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/affected.py
[rc]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/rcfile.py#L7
[backend]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/llm.py#L3587
[llm-cost]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/llm.py#L3444
[benchmark]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/benchmark.py
[qlog]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/querylog.py#L15
[agentsmd]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/always_on/agents-md.md
[skill-extract]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/skill.md#L165
[skill-b]: https://github.com/Graphify-Labs/graphify/blob/v0.9.108/graphify/skill.md#L214
[readme]: https://github.com/Graphify-Labs/graphify
[pypi]: https://pypi.org/project/graphifyy/0.9.108/
[llms]: https://docs.graphify.com/llms.txt
[cc]: https://docs.graphify.com/integrations/claude-code
[cc-md]: https://docs.graphify.com/integrations/claude-code.md
[codex]: https://docs.graphify.com/integrations/codex
[codex-md]: https://docs.graphify.com/integrations/codex.md
[team]: https://docs.graphify.com/cookbooks/shared-team-graph
[savings]: https://docs.graphify.com/open-source/features/honest-token-savings
[mcp]: https://docs.graphify.com/open-source/mcp-server
[fresh]: https://docs.graphify.com/open-source/keep-the-graph-fresh
[env]: https://docs.graphify.com/open-source/configuration/environment-variables
[cc-hooks]: https://code.claude.com/docs/en/hooks
[openai-hooks]: https://learn.chatgpt.com/docs/hooks
[codex-hooks]: https://github.com/Local-Cardboard/localcardboard/blob/dd8fb1a/.codex/hooks.json
[pr381]: https://github.com/Local-Cardboard/localcardboard/pull/381
[pr397]: https://github.com/Local-Cardboard/localcardboard/pull/397
[pr399]: https://github.com/Local-Cardboard/localcardboard/pull/399
