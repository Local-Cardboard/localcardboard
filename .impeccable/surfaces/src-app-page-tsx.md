---
version: 1
slug: "src-app-page-tsx"
primary_target: "src/app/page.tsx"
related_targets: []
---

# Landing page: the search page before a search (phone)

Mode: operate. Designed in Paper first (`10 Search`), built in code later. Ronny leads; each step is shown in Paper before the next. Working rules: `docs/agents/design.md`.

- **Audience and job:** a Magic player on a phone, often in a hurry, finding which nearby shop has a card. The search bar has the most weight; trending sits under it.
- **Content:** Sev's horizontal wordmark (never textured; light gray on the dark ground), Advanced, the search bar, the search area ("Tulsa, 74103 · 25 mi"), Trending near you, Popular in commander. Stock is sample data and labelled.
- **Chosen:** Display Case, round 1 (Nov 7, 2026). Ronny chose it "mostly for the spinning logo" and turned down the gradient frame around it.
- **Settled (Nov 7):** the shelf and price-tag stickers stay and are refined. The mascot is Sev's grinning card as ASCII, turned mid-spin. The draft is refined with Ronny one version at a time until the look is right; then it is built in code with the spin, checked on Ronny's phone, and #229 is written up from it.
- **For now:** grayscale only (colour is Sev's); card images are gray "Card image" boxes at the 488×680 ratio until the layout is right; before a search only, no other states.

## Direction contract

THESIS: the page is the glass case at a game shop's counter: the mascot turning at the top, the counter where you ask, the cards on show below. It refuses the category's centred-logo-over-a-bar hero with an empty page under it.

OWN-WORLD: smoked near-black ground, grays only until Sev's palette; ASCII mascot in dim gray as the one textured field, with no frame, box or gradient around it; a search bar in a slightly raised gray; card images whole on the shelf; price tags as small off-white stickers with dark type (Archivo Narrow), the one light surface on the page.

STORY: the player sees the shop-counter feel and the mascot, types a card at once, or taps a trending card whose tag already says the price and how many shops have it.

FIRST VIEWPORT: header (logo left, Advanced right); the ASCII mascot turning in the background of the top third, with no frame or gradient; the search bar full width, overlapping the mascot's lower part with a translucent fill (Ronny, Nov 7) so the mascot shows through faintly while the bar's text keeps AA contrast; then the search area; Trending near you as one shelf row of card images, about three visible, each with its price tag and name; Popular in commander starts at the fold.

FORM: Display Case, third on the ordered list (shop display case), seed:f0277c10cbe7f444. Raises: one field owns the texture (Factory Records sleeve); depth is the only rank: ground, shelf, sheet (acetate manual); trending rows keep their place when the ranking changes, with tabular figures (gate board); density without padding (Japanese dense web); hierarchy by size alone, no boxes around sections (type specimen).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

Note for this project: "DESIGN.md" in FINISH means Ronny's DESIGN.md is left untouched; any system Impeccable records goes in `.impeccable/design.json` (PRODUCT.md, Brand Commitments).
