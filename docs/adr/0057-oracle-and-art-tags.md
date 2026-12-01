# Use Scryfall’s community tags

Locally approximating a tag from card text missed cards, and reproducing the community’s tagging work would require ongoing curation. Local Cardboard imports the function and art tag files and includes child tags when searching a broader tag. A stable tag ID lets the project disable an individual vandalised tag even if its name changes.

## Consequences

Each tag file is a separate atomic snapshot. A drop in either tags or taggings can damage search, including broad tags with no direct taggings of their own, so the import checks both before applying removals.
