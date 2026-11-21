---
status: accepted
date: Nov 21, 2026
---

# Oxfmt formats the code, in Prettier's place

Oxfmt checks the code's layout in `npm run lint` and the pre-commit hook, and `npm run format` rewrites it, with Prettier's settings: 100 columns, and `package.json` keys left in their order. Its ignore list, in `.oxfmtrc.jsonc`, is `.prettierignore`'s, so docs, migrations and the Scryfall fixtures keep their bytes. It also reads `.gitignore`, as Prettier did.

**Why:**

- Measured on Nov 21, 2026 on the development machine, held to two cores as CI's runner is: `oxfmt --check .` took 0.11 s (median of 7, 0.10 to 0.14 s, 338 files) against 5.4 s for `prettier --check .` (median of 7, 4.9 to 6.0 s, 336 files), runs alternated, on the same tracked files.
- On CI's two-core runner, Prettier's part of the Lint step took 4.4 s (median of 29 green runs from Nov 19 to 21, 2.5 to 8.1 s), about a fifth of the step (17 to 25%), and Oxfmt's took 0.03 and 0.06 s in its first two runs. In the second, ESLint took 16.0 s against 16.4 s in the run before the switch, and the whole step 17 s against 22 s. The runner's speed varies more than the saving from run to run: with Prettier the whole step took 12 to 44 s.
- It checks every file Prettier did. With three blank lines added to every tracked file, both listed the same 336 files, as a whole-folder check and with each file named as lint-staged names them; Oxfmt also listed `bunfig.toml`, as it formats TOML. Neither listed a doc, a migration or a fixture.
- It laid out four files differently from Prettier: a union type that doesn't fit on one line starts each member on a line of its own (two files), an `if` stays on one line with its one statement when that statement ends in a comment, and a short CSS `font-family` list stays on one line. Those four were rewritten once, in the PR that made the switch.
- The cost is a second formatter's quirks: Oxfmt is at 0.x and says it matches Prettier closely, not exactly, so an upgrade can move a layout, and its own options (`sortPackageJson`, on by default) have to be turned off to keep Prettier's output.
