---
name: verify-localcardboard
description: Drive the real Local Cardboard app to prove a change works, the way a player or Ronny would use it. Covers the search command (card search, stock, search area), the imports, and the site's pages, each against a throwaway copy of the card database, with every command's output kept as evidence. Use after changing search, stock, shops, an import, a migration or a page, when asked to verify, prove or show that something works in the real app and not only in tests.
---

# Verify Local Cardboard

What a user touches today:

- **The search command**, `npm run search`. It is the product's search until there is a search screen (decision 61), and the primary surface.
- **The deck command**, `npm run deck`: checks a saved Moxfield deck or a pasted deck list against the counted shops' stock.
- **The imports**, `npm run import:*`, and the made-up stock seeder, `npm run dev-stock`.
- **The site**, `next dev`: the home screen `/`; and its production build, `npm run build` and `npm run start`.
- **The change checks**, `npm run db:generate`, `stock-reads`, `bench:suggest` and `ci:usage`, and Scryfall's side of a search, `scryfall:search` and `side-by-side`.

Everything goes through one helper, `.claude/skills/verify-localcardboard/scripts/lcb-verify.sh` (`$V` below). It gives each checkout one run: a throwaway database named for the checkout, a dev site on a port of its own, and an evidence folder outside the repository.

```sh
V=.claude/skills/verify-localcardboard/scripts/lcb-verify.sh
```

Read [`features/README.md`](features/README.md) before driving, then the feature's own file for its recipe.

## Launch

```sh
$V launch          # the database only: enough for search, stock and imports
$V launch --web    # the database and the dev site
```

- The database is `lcb_verify_<name>`, where the name is the checkout folder's in lower case with every other character turned into `_` (`doctor` prints it), a copy of the development database `localcardboard` (about 110,000 printings, 16 shops, made-up stock at each). The copy takes 8 to 20 seconds. While another session is connected to `localcardboard`, launch waits up to 20 seconds for it to leave, then copies it with `pg_dump` instead, which takes 1 to 1.5 minutes. Before the dump it lists the sessions still connected: each one's pid, client name and connection time. A template copy refused for any other reason stops launch with `createdb`'s own error. A copy that fails is dropped and launch exits 1. `LCB_VERIFY_SOURCE_DB` names another database to copy.
- Launch then runs this checkout's `db:migrate`, so a migration under test is applied to the copy and never to `localcardboard`.
- `--empty` starts instead from an empty database with this checkout's migrations and the shop file loaded: no cards, no stock. Use it for an import's first run.
- `--fresh` builds everything from nothing on a machine with no development database: migrations, `import:shops`, `import:scryfall`, `import:prices`, `import:tags`, `dev-stock`. It downloads Scryfall's and MTGJSON's files (about 150 MB) and takes about three and a half minutes. Don't use it where a development database exists.
- `--web` starts `next dev` on the first free port from 3100 to 3199, bound to 127.0.0.1. It never uses port 3000, which is the dev site Ronny looks at.
- Ready is the last block launch prints, which is `doctor`'s: migrations `N applied of N`, row counts above 0 for what the journey needs, and for the site a `dev site http://127.0.0.1:<port>` line. Launch waits for the home screen to answer 200 before it prints that.
- Running launch again keeps the database and applies any new migration. Run it again after adding one. A database whose launch stopped before it finished isn't kept: launch says to run `cleanup` first.

Teardown is `$V cleanup` (below).

## Doctor

```sh
$V doctor
```

Read-only. Run it first whenever anything looks off. It prints the checkout, the run folder, the database with its applied and expected migration counts, the row counts, the date and age of Scryfall's card file the printings came from (`none loaded` on an `--empty` database), whether the commit moved since launch, and whether the dev site is this run's own and answering. Until every migration has run, a count reads `?` for a table no migration has made yet, and so does the card file.

A search compared with Scryfall's today differs by whatever Scryfall changed since that card file, so name its date with the counts (LOC-190). To compare against today's data, load today's file into the run's copy first: `$V run import-today -- npm run -s import:scryfall`, about 6.5 minutes. It sends Scryfall four requests (the bulk-data entry, the card file, the sets and the symbols), one at a time at the machine's pace, so run it at most once per proof. It changes the copy only; `localcardboard` keeps its card file until Ronny says to load a new one there. It exits 1 when the database is missing, behind on migrations or without printings (unless launched with `--empty`), or the site is down. When Postgres refuses a count, or a table is missing once every migration has run, doctor stops with psql's error and exits 1.

## Drive

Each command runs in this checkout with `DATABASE_URL` and `PGHOST` pointed at the run's database, prints what the command printed, and keeps a numbered evidence file.

```sh
$V search '!"Lightning Bolt"'                                # npm run search -- …
$V search --place 36.154,-95.9928 --miles 10 'bolt'          # with a search area
LCB_VERIFY_LABEL=creatures $V search --page 2 t:creature     # names the evidence file
$V run shops -- npm run -s import:shops                      # any command
$V sql shop-rows 'SELECT slug, listed FROM shop ORDER BY slug'   # what is stored
$V page / home                                               # status, HTML and a picture
```

- `search` takes exactly what `npm run search --` takes. Its usage is the comment at the top of `src/db/search/command.ts`. Quote the search so the shell passes it whole.
- `run <label> -- <command…>` is for every other command: an import, `dev-stock`, `side-by-side -- --ours`. The exit code is the command's own.
- `sql <label> '<statement>'` is the second view after a command that writes: read the rows it should have changed. It runs any one statement, so it can also write; a recipe that uses it to write says how to put the baseline back.
- `page <path> [label]` needs `launch --web`. It saves the HTTP status, HTML, and a picture taken with agent-browser. It exits 1 unless the page answered 200.
- For clicks and typing, drive the run's dev site with agent-browser yourself (decision 129). It is a global tool on the server, not a repo dependency, and its config points it at a local Chromium, so it needs no install. Pass every command a session of its own, never the shared default one (`agent-browser session id --scope worktree --prefix lcb` prints a name for the checkout; `my-run` below stands for it), then read the page's controls and act on their refs:

  ```sh
  agent-browser --session my-run open http://127.0.0.1:<port>/<path>
  agent-browser --session my-run snapshot -i          # the controls, each with an @eN ref
  agent-browser --session my-run click @e3
  agent-browser --session my-run fill @e5 "sol ring"
  agent-browser --session my-run screenshot <evidence folder>/05-after.png
  agent-browser --session my-run close                # always, even after a failure
  ```

  Refs change when the page does, so take a new `snapshot -i` after each action that changes it. Its full guide is `agent-browser skills get core`.
- `eval "$($V env)"` sets the two variables in your own shell, for a command the helper can't wrap.

Never run `npm test` against the run's database or `localcardboard`: tests reset the tables they touch ([testing guide](../../../docs/agents/testing.md)), so `run` refuses direct and `-c`-wrapped `npm`/`pnpm`/`yarn`/`bun` test and Vitest invocations (it is a guardrail over common invocations, not a sandbox).

## Evidence

Evidence goes to the run folder `doctor` prints, `~/lcb-verify/<name>/evidence/` (`LCB_VERIFY_HOME` moves `~/lcb-verify`). For example, `03-search.txt` holds the command, database, commit, time, exit code, stdout, and stderr. A page gives `04-home.txt` with the URL and HTTP status and saves `04-home.html` and `04-home.png` alongside it. Look at each picture before citing it.

A proof meets these standards:

- It drives the user's path: the search command, an import command, a page. Calling `search()` or a module's function from a script proves the function, not the feature.
- It shows the action and the resulting state. After a command that writes, add a `sql` step that reads the rows back, and a `search` step that shows a player would see the change.
- It covers every entry point the feature's file lists. An entry point left out is reported as not verified, with the reason.
- It uses the real database engine and real card data. The made-up stock is the one stand-in: real stock arrives in M4, and `dev-stock` writes through the same stock module real stock will.
- A nightly import's `--check` reads the real files and touches no database. That is all it proves: nothing about what a run would store. To prove a load, run the import on an `--empty` or copied database and read the rows and the `import_run` row back.
- When a journey can't run because the data lacks something it needs, report the failure and add the reason to the feature's `Gotchas`. Never weaken the journey to make it pass.

Report with the evidence file paths, and say which commit and database they came from (each file records both).

## Cleanup

```sh
$V cleanup
```

Stops the dev site this run started, by its own process group, drops the run's database, and removes the run's state and logs. It never touches `localcardboard`, port 3000, or a process it didn't start. The evidence folder stays; delete it yourself once the proof has been reported and nobody needs it.

Run cleanup after a failed attempt too. Then check: `$V doctor` says the database is missing, and the evidence files are still there.

## Limits

- One run per checkout. Two agents in one checkout would share the database; work in separate worktrees.
- Postgres here gives non-superusers 57 of its 60 connections, as `superuser_reserved_connections` keeps 3. Every agent shares those 57. Don't run several searches at once from one run alongside tests in another. While all 57 are taken, a command that asks Postgres stops with psql's `remaining connection slots are reserved` error instead of calling a database missing or acting on a count it didn't get; run it again once a slot is free.
- `side-by-side` without `--ours`, `scryfall:search`, and the nightly imports call Scryfall or MTGJSON. Read `docs/agents/scryfall.md` first, and run each at most once per proof.
- There is no search, card or shop screen yet. When one is added, add its feature file and drive it with `page` and agent-browser.
- Keep this skill and the feature map current with `/maintain-verification-skill`.
