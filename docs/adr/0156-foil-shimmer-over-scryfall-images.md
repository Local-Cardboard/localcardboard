# Paint a foil shimmer over Scryfall's images of foil printings

Without a foil effect a player can't tell a foil printing at a glance, and many sites that show Scryfall's images add one, which Ronny regards as accepted practice among players (Dec 2, 2026). So in the search palette a printing that comes only in foil or etched finishes wears transitions-pro's organic shimmer painted over its image, with the band strengthened and colour-dodged into the art, although Scryfall's image terms ask apps not to colour-shift card images or cover the artist line. It is the one exception to showing Scryfall's images as supplied, and its look and tokens are in `DESIGN.md`, under "Motion".

## Considered Options

A rim drawn just outside the card kept Scryfall's terms, but at grid size it had only the selection ring's 2 px gap to draw in and stayed faint in light mode, even with a resting light between sweeps. The recipe's own band, tuned for a plain grey tile, was barely visible over card art; a `screen` blend turned the art milky, and `hard-light` tinted white text boxes pink. Hiding the shimmer under reduced motion, as the recipe ships it, would take the foil cue away from players who turn motion off.
