---
name: optical-alignment
description: Places an icon, a letter, a number or a shape where it looks centred to Ronny, which is often 1px away from where plain centring puts it. Use whenever something is centred or aligned by eye on a Paper board or in the site's UI (an icon in a button or beside a label, text in a pill or a circle, a mark beside two lines of text, a circle beside a square, a price's currency sign), when Ronny says something looks off-centre, too high, too low or left-heavy, and before telling him an alignment is right.
---

# Optical alignment

Ronny's eye decides where a thing looks centred. His answers are in `picks.json` beside this file: the cases he judged, and the rules they back. The tool is `npm run optical:align` (`src/tools/optical-alignment.ts`; usage at its top).

Two facts shape every step:

- **A model cannot see a 1px offset.** Never look at a screenshot and say a thing is centred or off. Measure the pixels, or ask Ronny.
- **No formula predicts his picks.** The box centre, the centre of ink mass and the x-height centre were each tried and each failed on some pick. A case with no rule gets no guess.

## 1. Describe the case and look up its rule

Describe the item with the words in `picks.json`, `features`: its `mark`, its `trait`s, its `setting`, and the `axis` (`x`, `y`, `size` or `padding`). Do each axis on its own.

```
npm run optical:align -- rule --mark chevron --trait pointed,thin-short --setting after-label --axis y
```

Run the lookup; do not read `picks.json` and reason from it. Its answer is final:

- **A rule matches:** apply its move (plus is down or right) from where plain centring puts the item. The output names the picks behind it.
- **"no rule: ask Ronny", or a tie:** go to step 2. The item stays at plain centring, with no offset, until Ronny picks. A case that is almost one he judged is still no rule: a one-digit pill that measures nearly a circle is a pill, and his pick for a digit in a circle does not carry over. A move made on your own judgment is wrong even when you say so.
- **A word is missing from the list:** that is a new case. Go to step 2.

Moves are whole pixels: every pick so far is one. Apply no half-pixel move unless Ronny picks one for that case.

## 2. No rule: give Ronny a row to judge

Make the versions with the tool, so the steps are exact:

```
npm run optical:align -- rows snippet.html --selector '#icon' --axis y --out rows-y.png
```

The snippet is the item in its real container, with the real font, size and padding. The output is one PNG and each version's measured distances. Keep the default steps, so the plain-centring version sits in the middle.

Give Ronny the image and the letters, and nothing that leans on him: no "C puts the ink in the middle", no guess at which he will pick. Where the ink's centre falls has not predicted his picks.

Ronny judges on the "Optical alignment tests" page in Paper (`docs/agents/design.md`). Every row there follows the same layout, and he asked for it after a mixed one confused him:

- one axis per row: up and down, or left and right, never both. A case with both gets two rows;
- each version exactly 1px from the next;
- versions lettered A, B, C.., the plain-centring one captioned "0 · maths";
- half-pixel steps (`--half`) only as a follow-up, after he says the answer lies between two versions.

A delegated Opus 5.5 builder adds the row to the Paper page; the main thread does not write to Paper in bulk. Give the builder the file id, the page, the case, the axis and the steps. Offsets on that page are `position: relative` with `top` or `left`.

Ask Ronny to comment on the version he means. Paper pins the comment to the row whatever he clicks, so read the pick from the comment's `xOffset` (`get_comment_thread`) against the versions' positions, then say back which version you read and let him correct it.

## 3. Record the pick

In the same change:

1. Add the pick to `picks.json`, `picks`: its case in words, its features, the axis, the pick, and the source (`pin`, `chat` or `reply`). A pick never names a rule.
2. If no rule gives that answer, add one or widen one. Prefer widening a rule to adding one, and never bend a rule so that an older pick stops matching.
3. Add the case's specimen to `SPECIMENS` in `src/tools/optical-alignment.ts`.
4. Run `npm run optical:align -- picks` and `npx vitest run test/optical-alignment.test.ts`. Both fail when any pick, old or new, gets a different answer from its rule.

A new pick that contradicts a rule is a finding. Show Ronny both cases side by side before changing either.

A pick can change on a second look: rows 01, 10 and 17 did. Ronny has said what he sees depends on how close he is and how far he has zoomed in: from far away plain centring can look right where 1px looks right up close. Record his latest answer, and say in the note what it replaced.

## 4. Check what was drawn

After applying a move in code, measure it:

```
npm run optical:align -- measure snippet.html --selector '#icon'
```

Compare the edge-to-ink distances with the plain-centring ones: they should differ by the move, and by nothing else. Put both sets of numbers in the reply to Ronny. On a Paper board, read the offset back from `get_jsx`.

## What this skill does not cover

- The crop of an icon's box beside a label and the 12-beside-16 padding on a Paper button: `npm run icon:balance` (`DESIGN.md`, "Icons"). Pick 19 agrees with that padding.
- Which icon, what size, what stroke: `DESIGN.md`, "Icons", and the `design-router` skill.
