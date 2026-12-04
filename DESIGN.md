# Design

The look of Local Cardboard, as far as it is decided. This file records status and rules. Token values live in `src/app/globals.css`, which wins when it and the Paper file disagree (decision 131). How a Paper board is made and reviewed is in `docs/agents/design.md`.

Read the status of a thing before you use it:

- **Decided:** Ronny agreed to it. Build with it.
- **In Paper:** it is on a board and in the file's tokens. Ronny may still adjust it. Use it, and say in your report that you did.
- **Not decided:** nobody has chosen. Ask Ronny. Never fill the gap from a habit, another design system or the old code.

A PR that changes a token in `src/app/globals.css` updates its status here and the Paper file too.

## Status

- **Decided (Ronny, Nov 19, 2026):** the second fresh start. The first design system is scrapped except its fonts. Its `DESIGN.md` is at commit `90ae8df`, for history only.
- **Decided (decision 89):** a page takes a component from shadcn/ui first, and from ui-sdk only for one shadcn doesn't ship. One shadcn theme styles both.
- **Decided (Ronny, Nov 30, 2026):** the search palette that opens from the search pill in `/prototypes/landing`, refined on the Search Palette and Search Palette Printings boards. Its type roles were decided on Dec 3, 2026.
- **In Paper:** colour (decision 128), spacing, corner radii, the search palette's geometry, elevation and outlines, and the search palette's motion and skeletons.
- **Not decided:** the rest of the home screen and every other screen, type outside the search palette, icons, motion outside the search palette, component restyling outside the search palette, and dark-mode versions of the illustrated logo marks.

## Colour

**In Paper (Nov 25, 2026; decision 128).** The scales are Radix Colors' `sand`, `green`, `amber`, `red` and `black-alpha`, plus a custom 12-step Broadwater Blue scale. Sev's five brand colours chose the scales and steps, and none is pinned as an exact value:

- Chess Ivory chose the warm neutral, `sand`.
- Dark Emerald chose `green`, for in stock.
- Mandarin Sorbet chose `amber`, for low stock and caution.
- Broadwater Blue seeds the custom scale, the interactive blue.
- Conker Brown chose the ink on amber.

Radix's natural gray beside a blue is `slate`. `sand` stays for Chess Ivory's warmth. The blue sits at least 15° of OKLCH hue from each status hue, so a link never reads as a stock status.

- Status hues are never decorative. Green means in stock, amber means low stock or caution, and red means an error or a destructive action only.
- Out of stock stays neutral and outlined, never red. Red is kept for errors, and the outline tells in stock from out of stock to a player with red-green colour-vision deficiency.
- Card symbols keep Scryfall's own colours. Never tint one to match the palette.
- Hover, disabled and destructive states are opaque, never an alpha overlay, so they read the same on a dark surface. An invalid control shows a red border only, so the shared focus ring stays visible on it.

## Typography

**Decided (Ronny, Nov 17, 2026; kept Nov 19, 2026).** Two families, no third:

- Texturina: card names and headings only, meaning page titles and section headings. Leave its optical sizing on.
- Commissioner: everything else, shop names and search syntax included.

Inside the search palette, text takes one of nine `text-palette-<role>` roles from `src/app/globals.css`. Commissioner's x-height is 0.496 of its size, smaller than Roboto's or Inter's, so 13, 15 and 17 px give it the apparent size of Material's 12, 14 and 16 px. Anything read as a sentence is 15 px or larger. Input text stays above 16 px so iOS Safari doesn't zoom into the field. The preview pane's title is in Texturina for a card and in Commissioner for a set or a shop.

## Rules from outside the design

Every screen obeys these:

- Scryfall's images are never cropped, altered, blurred or watermarked, and keep the artist and copyright visible ([data sources](docs/agents/data-sources.md)). The one exception is the foil shimmer over foil printings in the search palette (decision 156, `## Motion`).
- The site visibly credits MTGJSON and TCGplayer as a condition of using MTGJSON's prices (decision 5). Use [MTGJSON's brand assets](https://mtgjson.com/brand-assets/) unaltered, without implying endorsement.
- Every page's footer carries Wizards' Fan Content notice, word for word: "Local Cardboard is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC." The policy's terms are quoted in the [Scryfall research note](docs/research/scryfall-card-data.md#5-rules-and-etiquette).
- Set and card symbols come from our own copy, never hotlinked from Scryfall.

## Spacing, Radii, Containers and Surfaces

**In Paper (Dec 1, 2026).** The values are in `src/app/globals.css`. These rules choose between them:

- A raised surface draws its edge with its shadow's translucent 1 px ring, never a solid border. The ring must look at least as strong as the border it replaces, measured as CIELAB lightness difference against the surface behind it. A faint dark-mode ring disappears, so dark rings are about 16% white.
- In dark mode a raised surface is lighter than what it sits on. Raised cards sit on `--surface-sunken`, never `--muted`, which turns lighter than the cards on it.
- Keyboard focus is a 2 px outline with a 2 px gap, never a shadow. An outline survives Windows high-contrast mode, which removes every box shadow.
- A selected printing rises and the other tiles settle smaller. It has no ring. A click animates the change. Arrow keys and reduced motion change it instantly, because keyboard browsing must never lag behind the key. Hovering never selects: it shows the selected shadow's drop alone, so a pointer crossing the grid sets nothing moving.
- Under `prefers-contrast: more`, rings take solid border colours. Under forced colours, a surface that reads a shadow token through `var()` or behind a variant draws its own outline.

## Motion

**In Paper for the search palette (Ronny, Dec 1, 2026); Not decided elsewhere.** The search palette's motion uses transitions.dev's motion-token scale in `src/app/globals.css`. Paper has no motion tokens.

- Pick a token by what the motion does, never by the nearest number.
- A close is quicker than its open.
- The entrance carries the distance, and the exit drops it. Overshoot is for entrances only.

**Skeletons.** A skeleton is the real component's box with its content left out, sized to the line-height box of the text it stands for, so nothing shifts when the content arrives. Show one only after a short wait, so a fast answer never flashes one. A list that refilters keeps its previous results until the new ones arrive, with no skeleton. Reduced motion drops the pulse.

**Foil shimmer (Decided, Ronny, Dec 2, 2026; decision 156).** A printing that comes only in foil or etched finishes wears a shimmer painted over its image in the printing grid and the card preview. Its band is about three times the recipe's strength, because over card art Ronny could barely see the recipe's band. Under reduced motion the band holds still across the card's middle, so a foil card keeps its cue.
