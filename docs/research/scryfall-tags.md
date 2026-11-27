# Scryfall's tag files: research for the tag import (issue #45)

Checked on 2026-11-01 (about 17:30–18:45 UTC) against Scryfall's [bulk-data list][api-bulk] fetched at 17:30 UTC, the two tag files it named, [Oracle Tags][f-ot] (`updated_at` `2026-11-01T10:00:34.583+00:00`) and [Art Tags][f-at] (`2026-11-01T10:01:20.934+00:00`), the builds of 2026-10-28 that the issues' fixtures come from ([Oracle Tags][f-ot-1028], [Art Tags][f-at-1028]), that day's [Default Cards][f-dc] for the joins, the live pages for [Tags][tags], [Bulk Data][bulk], the [API overview][api], [Rate Limits][rate], the [syntax guide][syn-tagger], [Tagger tags][tt] and the [Terms][terms], and about 160 searches through `npm run scryfall:search` (§8, §9). Context7's copy of the API docs (`/websites/scryfall_api`, examples dated 2026-10-09) was read first and agreed with the live pages; every rule and number below was re-read live. Requests sent our User-Agent `LocalCardboard/0.3.1 (+https://localcardboard.com; contact@localcardboard.com)` and an Accept header. Figures marked "measured" come from counting those files that day with throwaway scripts. This note builds on [the search note][search-note] §5, which measured the 2026-10-28 files; it does not read our import code. Nothing here is a decision.

Terms follow the [glossary][gloss]: a **function tag** is what Scryfall calls an Oracle tag; a **tagging** is one link between a tag and a card (function tags) or an artwork (art tags).

## Summary for Ronny

Scryfall's volunteers label cards with "tags": what a card does (function tags, such as "sacrifice matters" or "fetchland") and what its picture shows (art tags, such as "squirrel"). Scryfall publishes both lists as two daily downloads, next to the card files we already load. Today the function-tag file is 6 MB and holds 4,597 tags; the art-tag file is 13 MB and holds 11,825.

The facts that matter most:

1. **Each line of a file is one tag, carrying its whole list of cards.** A tag line gives its ID, name, description, other names, the tags above and below it, and every card (or artwork) it is attached to. The biggest line is about 1 MB long.
2. **Tags form a family tree, and Scryfall's search walks it.** "Sacrifice matters" holds no cards itself; its three narrower tags hold them. Searching `otag:sacrifice-matters` on Scryfall finds all 136 of their cards. A tag can sit under up to 10 broader tags, and the tree is up to 10 levels deep for art tags.
3. **Names change; IDs don't.** Scryfall says to track tags by their ID. Between 2026-10-28 and today one art tag was renamed (`heartwood` became `heartwood-location`), and Scryfall's own search stopped answering to the old name.
4. **Scryfall's search is forgiving about tag names.** It ignores capitals, spaces, hyphens, apostrophes and accents, and accepts any of a tag's other names: `otag:sacrificematters`, `otag:"sacrifice matters"` and `otag:Sacrifice-Matters` all find the same 136 cards, and `art:chipmunk` finds the squirrels. When two tags squash to the same name, it searches both. A tag name it doesn't know gives no warning, just no cards.
5. **The files change a little every day.** Over 3½ days, about 1,000 function taggings and 3,000 art taggings were added and fewer than 300 removed in all (0.02–0.04%). Today's files were built at 10:00 UTC; the 2026-10-28 ones at 21:00 UTC.
6. **There is no separate licence.** Scryfall's normal data rules apply (free, no paywall, add something of our own), plus two requests from the Tags page: track tags by ID, and be able to hide a bad tag quickly.
7. **The land nicknames match tags closely.** 18 of the 22 land nicknames in #44 match one function tag card for card on Scryfall today, `gainland` matches two tags together, and the other three (`creatureland`, `filterland`, `storageland`) differ from the nearest tags by two to five named cards (§9).

Surprises: Scryfall's Tags page says each file is "a JSON array"; it is JSON Lines, like the card files. The page marks `description`, `aliases`, `parent_ids` and `child_ids` as possibly missing; in fact every tag has all four, with `null` for a missing description and `[]` for empty lists (unlike the card file, which leaves missing fields out). Weak taggings count in search. And Scryfall's own search treats `art:sun-dial` and `art:sundial`, two different tags, as one.

## 1. The files in the bulk-data list

`GET https://api.scryfall.com/bulk-data` returned a `list` of 7 objects, `has_more: false` (measured, [/bulk-data][api-bulk]). The two tag objects, verbatim:

```json
{"object":"bulk_data","id":"48da5752-eeb6-4126-bf97-8829e20ad14f","type":"art_tags","updated_at":"2026-11-01T10:01:20.934+00:00","uri":"https://api.scryfall.com/bulk-data/48da5752-eeb6-4126-bf97-8829e20ad14f","name":"Art Tags","description":"A JSON file containing all art (illustration) tags sourced from Tagger, the Scryfall community tagging project.","jsonl_download_uri":"https://data.scryfall.io/art-tags/art-tags-20261101100120.jsonl.gz","compressed_size":13283415}
{"object":"bulk_data","id":"bd8df61e-5d0a-47a2-9086-40137a645b98","type":"oracle_tags","updated_at":"2026-11-01T10:00:34.583+00:00","uri":"https://api.scryfall.com/bulk-data/bd8df61e-5d0a-47a2-9086-40137a645b98","name":"Oracle Tags","description":"A JSON file containing all Oracle tags sourced from Tagger, the Scryfall community tagging project.","jsonl_download_uri":"https://data.scryfall.io/oracle-tags/oracle-tags-20261101100034.jsonl.gz","compressed_size":6090800}
```

- **Type names** are `oracle_tags` and `art_tags`. The bulk page's field list has the same eight fields as every bulk object: `id`, `uri`, `type`, `name`, `description`, `updated_at`, `jsonl_download_uri` ("The URI that hosts this bulk as jsonl.gz for fetching") and `compressed_size` ("The size of the compressed jsonl.gz file in integer bytes"), plus `object` ([bulk][bulk]).
- **The `id` of each bulk object stays the same across builds.** Context7's copy of 2026-10-09 shows the same two IDs (`48da5752-…`, `bd8df61e-…`) with `updated_at` `2026-10-09T21:01:11.878` and `21:00:33.548` and their own URLs ([Context7, /websites/scryfall_api][ctx7]).
- **The URL changes every build:** its timestamp is `updated_at` to the second (`…20261101100034…` for `10:00:34.583`), as for the card files ([card-data note][card-note] §1; measured).
- **A stable link:** `/bulk-data/oracle-tags?format=file` and `/bulk-data/art-tags?format=file` answered `302` to today's files; `/bulk-data/oracle_tags` and `/bulk-data/art_tags` (underscores, no `format`) answered `200` with the bulk object (measured; [/bulk-data/:type][bulk-type]).
- **Sizes:** Oracle Tags 6,090,800 bytes compressed, 18,953,394 uncompressed (3.1×); Art Tags 13,283,415 compressed, 43,926,453 uncompressed (3.3×) (measured). The bulk page shows them as "5.81 MB" and "12.7 MB" (MiB) ([bulk][bulk]).
- **HTTP:** both downloads came back `Content-Type: application/gzip`, no `Content-Encoding`, `Content-Length` equal to `compressed_size`, `Cache-Control: public, max-age=31556952`, a `Last-Modified` 0–2 s after `updated_at`, and an ETag equal to the MD5 of the bytes (`f6e2189e8861930ab4fea1b5139c6d01` for Oracle Tags, `f50d4d7cfdb3f1872b314a2f41b45cc1` for Art Tags) (measured). The 2026-10-28 builds were still served on 2026-11-01 (measured).
- **Build times:** the 2026-10-09 and 2026-10-28 builds were made at about 21:00 UTC ([ctx7][ctx7]; [f-ot-1028][f-ot-1028]); today's at about 10:00 UTC (measured). Scryfall: "Bulk data is only collected once every 12-24 hours" ([bulk][bulk]); "Tags are available as bulk data files and are updated daily" ([tags][tags]).
- **What the bulk page says about them:** "The Art Tags and Oracle Tags files contain community-maintained tag data from the Tagger project. See the Tags documentation for the object format and guidance on joining tags to cards" ([bulk][bulk]).

## 2. File format

The bulk page: "Each bulk file is a gzipped JSONL (JSON Lines) archive … They are not wrapped in tarballs (it's just `.gz`, not `.tar.gz`)" ([bulk][bulk]). The Tags page instead says "Each file contains a JSON array of tag objects as described above" ([tags][tags]). The files follow the bulk page (measured, both files of both dates):

- Bytes start `1f 8b 08` (gzip, deflate). One gzip member. Header times 2026-11-01 10:00:33 and 10:01:18 UTC.
- One tag per line, `\n`-separated, with a final `\n`; no `\r`, no byte-order mark, no wrapping array. Line counts equal tag counts: 4,597 (Oracle Tags) and 11,825 (Art Tags).
- Lines are sorted by tag `id`.
- Taggings sit inside their tag's line, so lines are long: the longest is 656,603 characters in Oracle Tags and 1,090,674 in Art Tags.
- All text is UTF-8 with no escapes for non-ASCII: labels such as `zettai ryōiki` and the alias `絶対領域` appear as written.
- Every line has the same 11 keys, in the same order: `object`, `id`, `label`, `slug`, `type`, `uri`, `description`, `parent_ids`, `child_ids`, `aliases`, `taggings`.

## 3. Fields

### 3.1 A tag

Scryfall's field list ([tags][tags]), with what the files hold (measured, 2026-11-01):

| Field | Scryfall | Measured |
|---|---|---|
| `object` | "A content type for this object, always `tag`." | Always `tag` |
| `id` | UUID. "A unique and stable UUID for this tag." | All distinct |
| `slug` | "A URL-safe identifier for the tag, e.g. `squirrel`. Slugs may change over time; use `id` as a stable reference." | All distinct within a file; all lower-case `[a-z0-9]` words joined by single hyphens. 37 slugs are used by both a function tag and an art tag (`brainstorm`, `changeling`, `charm`, …) |
| `label` | "A human-readable name for this tag, e.g. `Squirrel`." | All lower case. Function tags: always the slug, or the slug with spaces for hyphens (`sacrifice matters`). Art tags: the same or with punctuation the slug turns into hyphens (`heartwood (location)`, `s.h.i.e.l.d.`), and 52 with accents the slug drops (`doppelgänger`, `éowyn`). Every label becomes its slug once accents are dropped and runs of other characters become one hyphen |
| `uri` | "A link to this tag on the Tagger site." | `https://tagger.scryfall.com/tags/card/<slug>` (function) or `…/tags/artwork/<slug>` (art), always ending in the slug |
| `type` | "`illustration` for art tags or `oracle` for oracle tags." | Every Oracle Tags line is `oracle`, every Art Tags line `illustration` |
| `description` | String, Nullable. "An optional description of what this tag represents." | Always present; JSON `null` on 3,217 of 4,597 function tags and 9,855 of 11,825 art tags |
| `parent_ids` | Array, Nullable. "UUIDs of parent tags in the tag hierarchy within this bulk file." | Always an array, never `null`; `[]` on 917 function tags and 3,231 art tags |
| `child_ids` | Array, Nullable. "UUIDs of child tags …" | Always an array; `[]` on 3,894 and 10,031 |
| `aliases` | Array, Nullable. "Alternative names the community uses for this tag." | Always an array; `[]` on 3,848 and 10,725. 749 function tags carry 856 aliases; 1,100 art tags carry 1,426 |
| `taggings` | Array. "An array of tagging objects associating this tag with specific cards." | Always an array; `[]` on 140 function tags and 254 art tags |

Aliases are all lower case but not slug-shaped: 243 function-tag and 740 art-tag aliases contain spaces or other characters, such as `dethrone effect`, `modal-1/3`, `d&d item`, `kolaghan's clan`, `kingpin (marvel)`, `võx` and `絶対領域`. No alias equals its own tag's slug, and none equals another tag's slug or alias, even after turning runs of non-letters into hyphens (measured).

### 3.2 A tagging

"Each entry in the `taggings` array links a tag to a specific card. Art tag taggings use `illustration_id`; oracle tag taggings use `oracle_id`" ([tags][tags]):

| Field | Scryfall | Measured |
|---|---|---|
| `illustration_id` | UUID, Nullable. "For art tags: the `illustration_id` of the card artwork that has this tagging." | On every art tagging, never on a function tagging |
| `oracle_id` | UUID, Nullable. "For oracle tags: the `oracle_id` of the card that has this tagging." | On every function tagging, never on an art tagging |
| `weight` | String. "How prominently the tag applies to this card." | Always present. Function: `median` 239,016, `very_strong` 629, `strong` 1, no `weak`. Art: `median` 490,934, `strong` 6,070, `weak` 4,713, `very_strong` 2,723 |
| `annotation` | String, Nullable. "An optional note providing additional context for this specific tagging." | Left out when empty (not `null`); present on 3,381 function and 5,418 art taggings |

The key that isn't used is left out, not `null`. No tag lists the same card or artwork twice (measured). Scryfall's weights: `very_strong` "The subject is exemplary for the image or card text", `strong` "a primary focus", `median` "A normal tagging with no special weight applied", `weak` "a minor detail or background element" ([tags][tags]).

### 3.3 Real lines

The shortest lines with each kind of field filled, verbatim from the 2026-11-01 files:

```json
{"object":"tag","id":"58215fbd-151c-482f-ab6c-9e704e672660","label":"tutor-creature-rat","slug":"tutor-creature-rat","type":"oracle","uri":"https://tagger.scryfall.com/tags/card/tutor-creature-rat","description":"Cards that tutor Rat cards.","parent_ids":["23fd5e7c-3ddc-49b0-818f-bd5fabb04d8f"],"child_ids":[],"aliases":["tutor-rat"],"taggings":[{"oracle_id":"acba24c1-168c-473b-96bb-1ba836c69f22","weight":"median"}]}
{"object":"tag","id":"0162d00f-d24e-4db9-b480-41f1d45460ae","label":"seek-cast","slug":"seek-cast","type":"oracle","uri":"https://tagger.scryfall.com/tags/card/seek-cast","description":null,"parent_ids":["bd1f5a8d-b625-4153-9764-de1a0bb521bb"],"child_ids":[],"aliases":[],"taggings":[{"oracle_id":"139efb5c-55a1-4890-9212-ac2e8ea4ee7d","weight":"median","annotation":"Proto-Seek"}]}
{"object":"tag","id":"883f5110-3773-45fe-8ef7-a3b90a8f77ad","label":"typal","slug":"typal","type":"oracle","uri":"https://tagger.scryfall.com/tags/card/typal","description":null,"parent_ids":[],"child_ids":["8047bd80-db1d-4437-ad82-7e9bca525a79"],"aliases":[],"taggings":[]}
{"object":"tag","id":"72a30f17-0049-4ac5-808c-8a1f9b6ef766","label":"mbira","slug":"mbira","type":"illustration","uri":"https://tagger.scryfall.com/tags/artwork/mbira","description":"Also known as a Kalimba, a plucked instrument originating from Zimbabwe.","parent_ids":["97825c7f-b27a-47e5-a60d-c3bb684a1536"],"child_ids":[],"aliases":["kalimba"],"taggings":[{"illustration_id":"8b582fa4-5020-4565-9b6b-10daa7677a2e","weight":"median"}]}
{"object":"tag","id":"bb7972cf-0abe-425b-a8b5-6e2dba91391c","label":"elwing","slug":"elwing","type":"illustration","uri":"https://tagger.scryfall.com/tags/artwork/elwing","description":null,"parent_ids":[],"child_ids":[],"aliases":[],"taggings":[{"illustration_id":"12a185a7-280d-46ac-8d21-6e82aaa85b53","weight":"median","annotation":"The bird."}]}
{"object":"tag","id":"4798a711-5c1a-458d-9211-055207e5d0fe","label":"zircon","slug":"zircon","type":"illustration","uri":"https://tagger.scryfall.com/tags/artwork/zircon","description":null,"parent_ids":[],"child_ids":[],"aliases":[],"taggings":[]}
```

And `sacrifice-matters`, the parent with no taggings of its own that #46 names, whole:

```json
{"object":"tag","id":"22aee825-b6ba-4175-8056-5f88fce1205a","label":"sacrifice matters","slug":"sacrifice-matters","type":"oracle","uri":"https://tagger.scryfall.com/tags/card/sacrifice-matters","description":"Cards that give you some kind of benefit for sacrificing stuff, or for making your opponent sacrifice stuff.","parent_ids":[],"child_ids":["af82f37d-a37d-4363-8c1c-6be4fbe1830f","0c9ec50d-e1f1-40e8-a862-14f40c4546b6","56d2e796-52d9-46e4-9df8-711b20e8661c"],"aliases":["synergy-sacrifice","thank you for your sacrifice"],"taggings":[]}
```

## 4. The hierarchy

"Tags are organized into a hierarchy using `parent_ids` and `child_ids`, which reference other tag `id` values within the same bulk file. … The bulk data only includes direct taggings. A parent tag such as `animal` will have no direct taggings of its own — to find all illustrations tagged `animal`, traverse its `child_ids`, find those tags in the bulk data, and collect their taggings" ([tags][tags]). Measured, 2026-11-01:

| | Function tags | Art tags |
|---|---|---|
| Tags | 4,597 | 11,825 |
| Taggings | 239,646 | 504,440 |
| Things tagged | 36,449 oracle IDs | 54,006 illustration IDs |
| Tags with no parent (roots) | 917 | 3,231 |
| Tags with more than one parent | 711 (up to 10 parents) | 5,120 (up to 8) |
| Longest chain, counting both ends | 7 tags | 10 tags |
| Tags with no taggings | 140 (138 have children) | 254 (240 have children) |

- Every `parent_ids` and `child_ids` entry names a tag in the same file, and every link appears from both ends (if A lists B as a child, B lists A as a parent). No loops (measured, both files, both dates).
- So the hierarchy is a family tree where a tag can have several parents (`cycle-bondland` sits under `cycle-dual-land`, `conditional-tapland` and `multiplayer`), not a simple tree. A card can reach a parent through more than one child.
- 2 function tags and 14 art tags have neither taggings nor children (`typal-eye`, `zircon`): they match nothing (§8).
- `sacrifice-matters` has no taggings; its 3 children hold 140 oracle IDs. `death-trigger` has 597 direct taggings and 1,682 oracle IDs with its 11 descendants. `art:animal` has none and 13,363 illustrations through its descendants (measured).

## 5. How much the files change

Comparing the 2026-10-28 builds with the 2026-11-01 builds, by tag `id` and (tag, card or artwork) pair (measured):

| | Function tags | Art tags |
|---|---|---|
| Tags added / removed | 6 / 0 | 60 / 1 (`fire-spout`) |
| Slugs changed | 0 | 1 (`heartwood` → `heartwood-location`, label `heartwood (location)`) |
| Tags whose aliases changed | 17 | 78 |
| Tags whose parents or children changed | 11 | 33 |
| Taggings before → after | 238,710 → 239,646 | 501,687 → 504,440 |
| Taggings added / removed | 992 / 56 (0.02%) | 2,969 / 216 (0.04%) |

New function tags include `cycle-trk-anomaly`, `typal-vulcan` and `repeatable-land-tokens`. Scryfall: "Tag data is subject to change as the community adds, edits, and removes tags" ([tags][tags]).

## 6. Joining tags to cards

Scryfall: "Art tags — match each tagging's `illustration_id` against the `illustration_id` field in the Unique Artwork bulk file. Oracle tags — match each tagging's `oracle_id` against the `oracle_id` field in the Oracle Cards bulk file" ([tags][tags]). Against today's Default Cards (`default-cards-20261101100643`, the file our card import loads) (measured):

- Every tagged oracle ID (36,449) is in Default Cards, on a card or on a card face.
- Every tagged illustration ID (54,006) is in Default Cards. 1,978 of them appear only on a card face (`card_faces[].illustration_id`), never at the top of a card, so a join on the top-level field alone misses them. Default Cards has 4,969 face-only illustration IDs in all.
- 885 tagged oracle IDs and 1,197 tagged illustration IDs have no paper printing. Tags also reach extras: tagged oracle IDs include 726 token, 213 planar, 106 vanguard, 102 scheme and 83 emblem printings' cards.
- Tags are not in card objects: the card docs list no tag field ([cards][cards]), and no card in Default Cards has one ([search note][search-note] §5).

## 7. Rules that apply

- **No licence of their own.** The API overview's data rules apply to all Scryfall data: free of charge "for the primary purpose of creating additional Magic software"; "You may not 'paywall' access to Scryfall data"; "You may not simply repackage, republish, or proxy Scryfall data. Your software must create additional value for end-users"; no implying Scryfall's endorsement ([api][api]). Tagger is one of the services the Terms cover; contributors keep ownership of what they post and give Scryfall "a non-exclusive, sub-licensable, royalty-free, worldwide license to access, use, transform, and display your content" ([terms][terms]). No Creative Commons or other licence for tag data was found.
- **Requests for apps from the Tags page:** "Do not treat tag slugs or labels as permanent identifiers in your application. Use the `id` field (a stable UUID) to track specific tags across data updates." "Downstream applications are strongly recomended to implement a way to temporarily disable display of individual tags" ([tags][tags]).
- **Quality:** "Scryfall performs content moderation on Tagger data. However, we cannot guarantee that tag data is 100% free from intentional errors or abuse" ([tags][tags]). Taggers are Scryfall supporters: "Create a Scryfall account and become a Scryfall supporter and then jump into Tagger!" ([tt][tt]).
- **Headers:** "All HTTP requests to api.scryfall.com must include a User-Agent header and an Accept header. Your User-Agent header must be accurate to your usage context … Do not allow HTTP libraries to choose the header for you" ([api][api]).
- **Rate limits:** the `/bulk-data` call falls under "All other methods — 10/second (100ms)"; "The direct file origins located at `*.scryfall.io` do not have rate limits"; "Recieving an HTTP 429 response will result in your access being limited for 30 seconds … It is not acceptable to ignore HTTP 429 responses" ([rate][rate]). The files are on `data.scryfall.io`.
  - Nov 27, 2026: our own limit is stricter, at most one request a second to any Scryfall host, the tag files' too, from all our processes together (decision 139).
- **Stability:** the Tags page carries a "New" label in the docs menu ([tags][tags]). Scryfall has announced nothing about the tag files' format; the tag files were added to the bulk list between 2026-05-07 and 2026-06-06 without a blog post ([search note][search-note] §5). The field docs and the files already disagree in two places (§2, §3.1).

## 8. What Scryfall's tag search words match

The syntax guide: "You can use `art:`, `atag:`, or `arttag:` to find things in a card's illustration. You can use `function:`, `otag:`, or `oracletag:` to find "Oracle" tags which describe the function of the card. Data for these two features comes from the Tagger project" ([syn-tagger][syn-tagger]). It says nothing about child tags, aliases or name matching; the rest is measured with `npm run scryfall:search` on 2026-11-01 (cards unless "artworks"; extras left out, as on Scryfall, except where marked):

| Search | Scryfall | From the file | What it shows |
|---|---|---|---|
| `otag:sacrifice-matters` | 136 | 0 direct; 140 oracle IDs with its 3 children | Children included |
| `otag:fetchland` | 56 | 21 direct; 56 with 7 descendants | Children included |
| `otag:painland` | 52 | 36 direct; 52 with 4 descendants | Children included |
| `otag:tutor-enchantment` | 37 | 16 direct; 38 with 7 descendants, over 3 levels | Grandchildren included |
| `art:animal` | 10,009 | 0 direct; 13,363 illustrations with 1,143 descendants | Same for art tags |
| `art:squirrel`, `--unique art` | 234 artworks | 148 direct; 250 illustrations with its descendants (9 children) | Same |
| `function:fetchland`, `oracletag:fetchland`, `otag=fetchland` | 56 each | | All spellings, and `=` |
| `atag:squirrel`, `arttag:squirrel`, `art:chipmunk` | 199 each, as `art:squirrel` | `chipmunk` is an alias of `squirrel` | Aliases work |
| `otag:"dethrone effect"`, `otag:dethrone-effect`, `otag:pseudo-dethrone` | 12 each | alias `dethrone effect` of `pseudo-dethrone` | Spaces and hyphens are the same |
| `otag:Sacrifice-Matters`, `otag:sacrifice_matters`, `otag:"sacrifice matters"`, `otag:sacrificematters`, `otag:sacrifice--matters` | 136 each | | Capitals, `_`, spaces, doubled and missing hyphens are ignored |
| `otag:sacrifice-matter` | 0 | | No prefix matching |
| `art:doppelgänger`, `art:doppelganger` | 104 each | label `doppelgänger`, slug `doppelganger` | Accents ignored (or the label is searched) |
| `art:"kolaghan's clan"`, `art:kolaghans-clan`, `art:kolaghan-s-clan`, `art:kolaghanclan`, `art:kolaghansclan`, `art:kolaghan-clan` | 46 each | slug `kolaghan-clan`, alias `kolaghan's clan` | Names compare with every non-letter removed |
| `otag:"modal-1/3"`, `otag:modal-1-3`, `otag:charm` | 115 each | alias `modal-1/3` of `charm` | Same |
| `art:"kingpin (marvel)"`, `art:kingpin-marvel`, `art:wilson-fisk` | 6 each | alias of `wilson-fisk` | Same |
| `art:絶対領域` | 227 | alias of `zettai-ryoiki` | Non-Latin aliases work |
| `art:sundial`, `art:sun-dial` | 8 each | two tags: `sundial` (7 direct), `sun-dial` (1) | Two tags with the same squashed name are searched together |
| `art:shield`, `art:s-h-i-e-l-d`; `art:aura`, `art:au-ra` | 1,132 each; 44 each | two tags each | Same |
| `art:heartwood` | 0 | the slug until 2026-10-28, now `heartwood-location` | Old slugs stop working |
| `art:fire-spout` | 0 | removed after 2026-10-28 | |
| `otag:typal-eye`, `otag:tribal-eye`, `art:zircon` | 0 | tags with no taggings and no children | |
| `otag:zzz-no-such-tag` | 0 | | No warning for an unknown tag; Scryfall's answer is the same as for an empty one |
| `otag:brainstorm` / `art:brainstorm` | 16 / 2 | a slug used by both kinds | The two kinds are separate |
| `art:pterodon`, `art:sizzling-feet`, `--unique art --extras` | 5, 11 | 5 taggings (4 `weak`), 11 (3 `weak`) | Weak taggings count |

Other counts from [the search note][search-note]: `otag:death-trigger` 1,611 (2026-10-29) and `id<=bg otag:blood-artist-ability` 33, the same as the file.

With every non-letter removed and accents dropped, 8 of the 13,212 art-tag names (slugs, labels and aliases) are shared by two tags (measured) (`sundial`, `warpick`, `betor`, `blackbeard`, `shield`, `mailbox`, `aura`, `seaweed`); no function-tag names are. One alias, `絶対領域`, has no Latin letters at all.

## 9. Land "cycle" tags, for #44

The Oracle Tags file has 170 tags whose slug starts with `cycle-` and contains `land`, and broader tags such as `fetchland` (56 cards), `filterland` (74), `gainland` (54) and `painland` (52) (measured). For each land nickname in #44, the closest tag, and two searches on Scryfall: the nickname minus the tag, and the tag minus the nickname (measured, 2026-11-01). Cards from the file count each tag's descendants.

| Nickname | Scryfall | Tag | Tag on Scryfall | Difference |
|---|---|---|---|---|
| `is:bikeland` | 10 | `cycle-dual-cycling-land` (alias `cycle-bicycle-land`) | 10 | none |
| `is:bondland` | 10 | `cycle-bondland` (children `cycle-bbd-bond-land`, `cycle-cmr-bond-land`) | 10 | none |
| `is:bounceland` | 17 | `bounceland` (alias `karoo land`) | 17 | none |
| `is:canopyland` | 6 | `cycle-horizon-land` (alias `cycle-canopy-land`) | 6 | none |
| `is:checkland` | 10 | `cycle-checkland` | 10 | none |
| `is:creatureland` | 51 | `creatureland` (aliases `manland`, `man land`) | 56 | the tag adds Ba Sing Se, Foundry Groundbreaker, Hostile Hostel // Creeping Inn, Shifting Woodland, Westvale Abbey // Ormendahl, Profane Prince |
| `is:dual` | 10 | `cycle-abu-dual-land` | 10 | none |
| `is:fastland` | 10 | `cycle-fastland` | 10 | none |
| `is:fetchland` | 10 | `cycle-fetchland` (children `cycle-zen-fetchland`, `cycle-ons-fetchland`) | 10 | none |
| `is:filterland` | 22 | `cycle-hybrid-filterland` + `cycle-ody-filterland` | 10 + 10 | the nickname adds Cascading Cataracts and Crystal Quarry |
| `is:gainland` | 15 | `cycle-ktk-gainland` + `cycle-zen-refugeland` | 10 + 5 | none |
| `is:painland` | 10 | `cycle-painland` | 10 | none |
| `is:pathway` | 10 | `cycle-pathway` | 10 | none |
| `is:scryland` | 10 | `cycle-block-ths-scry-land` (alias `cycle-scryland`) | 10 | none |
| `is:surveilland` | 10 | `cycle-dual-surveil-land` | 10 | none |
| `is:shadowland` | 10 | `cycle-reveal-land` | 10 | none |
| `is:shockland` | 10 | `cycle-rav-shockland` (alias `cycle-shockland`) | 10 | none |
| `is:slowland` | 10 | `cycle-slowland` (alias `slowland`) | 10 | none |
| `is:storageland` | 12 | `cycle-fem-storage-land` + `cycle-tsp-storage-land` | 5 + 5 | the nickname adds Crucible of the Spirit Dragon and Mage-Ring Network; the wider `storage-land` tag (20) adds 8 others |
| `is:tangoland` | 10 | `cycle-tangoland` | 10 | none |
| `is:tricycleland` | 10 | `tricycle-land` | 10 | none |
| `is:triland` | 10 | `cycle-triple-tapland` (children `cycle-ktk-wedgeland`, `cycle-ala-shardland`) | 10 | none; the wider `cycle-triland` (35) adds 25 |

Scryfall doesn't say whether its nicknames come from these tags. Some of the closest tags are not `cycle-` tags (`bounceland`, `creatureland`, `tricycle-land`), and one nickname is two tags together (`gainland`, `filterland`, `storageland`).

## 10. What a nightly import has to handle

Facts from §1–§8 that bear on #45, without choosing anything:

- Find the files by `type` (`oracle_tags`, `art_tags`) in `/bulk-data`; `updated_at` and the URL change each build, the bulk object's `id` doesn't (§1).
- Each file is gzipped JSON Lines, not a JSON array, one tag per line; a line can be over 1 MB, and the whole uncompressed file is 19 MB or 44 MB (§2).
- `description` is `null` when missing; the four arrays are always present; `annotation` is left out when missing; a tagging has exactly one of `oracle_id` and `illustration_id`, matching the file (§3).
- Taggings carry `weight` and sometimes `annotation`; Scryfall's search ignores weight (§8).
- Links point only inside the same file, from both ends, with no loops; a tag can have several parents; chains are up to 10 tags long (§4).
- Slugs can change, and tags and taggings are removed as well as added (§5).
- Art taggings join to face-level illustration IDs on 1,978 artworks (§6).
- Names to search by: slug, label and aliases, compared without capitals, accents, spaces and punctuation, with two tags sometimes sharing a name (§8).

## Requests made

| | Request | Answer |
|---|---|---|
| r01 | `GET https://api.scryfall.com/bulk-data` | 200, 7 objects |
| r02–r05 | the four tag files of 2026-11-01 and 2026-10-28 on `data.scryfall.io` | 200 each |
| r06–r07 | `GET /bulk-data/oracle-tags?format=file`, `/bulk-data/art-tags?format=file` | 302 to today's files |
| r08–r09 | `GET /bulk-data/oracle_tags`, `/bulk-data/art_tags` | 200 |
| r10–r16 | scryfall.com `/docs/api/tags`, `/docs/api/bulk-data`, `/docs/tagger-tags`, `/docs/syntax`, `/docs/terms`, `/docs/api`, `/docs/api/rate-limits` | 200 each |
| r17 | `default-cards-20261101100643.jsonl.gz` | 200 |
| s01–s160 | Scryfall searches through `npm run scryfall:search`, about one a second: §8 and §9's queries | |

## Open questions

- **How Scryfall's search finds a tag by name.** It ignores capitals, spaces and punctuation, folds accents and searches aliases; whether it compares labels or only slugs and aliases can't be told apart from these files (every label squashes to its slug). Its exact rule is not documented.
- **Two tags with one squashed name.** Scryfall searches both (`sundial`/`sun-dial`). Whether that is intended or an accident of its matching isn't stated.
- **Unknown tags.** Scryfall returns no warning for a tag it doesn't know; #46 asks for one. That is a difference from Scryfall to accept or drop.
- **Build time.** The tag files were built at about 21:00 UTC on 2026-10-09 and 2026-10-28, and at 10:00 UTC on 2026-11-01. Whether Scryfall builds them twice a day (as Default Cards was on 2026-10-28) or moved the time isn't known; the bulk page says only "once every 12-24 hours".
- **How long old builds stay up.** The 2026-10-28 files were still served on 2026-11-01; no page says for how long.
- **Format stability.** The Tags page is marked "New", and it disagrees with the files (JSON array, Nullable fields). Which one Scryfall will change to match is unknown.
- **Whether the land nicknames are built from these tags.** 18 of 22 match one tag exactly, one matches two tags, and three differ by named cards; Scryfall doesn't say how its nickname lists are kept.
- **What Scryfall counts for a tag.** Its counts are a little under the file's (`art:animal` 10,009 cards against 13,363 illustrations; `otag:tutor-enchantment` 37 against 38 oracle IDs), consistent with leaving out extras, tokens and non-paper cards, but not checked card by card here.
- **Tags on card faces with their own oracle ID.** Default Cards has face-level `oracle_id`s on reversible cards; whether any tagging uses one wasn't counted separately.

[api-bulk]: https://api.scryfall.com/bulk-data
[bulk]: https://scryfall.com/docs/api/bulk-data
[bulk-type]: https://scryfall.com/docs/api/bulk-data/type
[tags]: https://scryfall.com/docs/api/tags
[api]: https://scryfall.com/docs/api
[rate]: https://scryfall.com/docs/api/rate-limits
[cards]: https://scryfall.com/docs/api/cards
[syn-tagger]: https://scryfall.com/docs/syntax#tagger
[tt]: https://scryfall.com/docs/tagger-tags
[terms]: https://scryfall.com/docs/terms
[ctx7]: https://context7.com/websites/scryfall_api
[f-ot]: https://data.scryfall.io/oracle-tags/oracle-tags-20261101100034.jsonl.gz
[f-at]: https://data.scryfall.io/art-tags/art-tags-20261101100120.jsonl.gz
[f-ot-1028]: https://data.scryfall.io/oracle-tags/oracle-tags-20261028210039.jsonl.gz
[f-at-1028]: https://data.scryfall.io/art-tags/art-tags-20261028210121.jsonl.gz
[f-dc]: https://data.scryfall.io/default-cards/default-cards-20261101100643.jsonl.gz
[search-note]: scryfall-search.md
[card-note]: scryfall-card-data.md
[gloss]: ../../GLOSSARY.md
