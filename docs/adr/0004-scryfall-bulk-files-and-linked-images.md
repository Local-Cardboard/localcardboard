# Import Scryfall card data and link its card images

A per-card API sync would consume a request for every changed printing, so the catalogue imports Scryfall’s bulk files. The site links card images from Scryfall because keeping a local image library would add a large download and a recurring sync job. The site will serve its own copies of set and card symbols because Scryfall recommends downloading set symbols it may redraw.
