import { Logo } from "../../components/ui/logo";
import { logoMeta } from "../../components/ui/logo.meta";
import { ResultTile } from "../../components/ui/result-tile";
import { resultTileMeta } from "../../components/ui/result-tile.meta";
import { ShopPrices } from "../../components/ui/shop-prices";
import { shopPricesMeta } from "../../components/ui/shop-prices.meta";
import { Cell, Component } from "./cell";
import { listings, manyShops } from "./samples";

export function Tiles() {
  return (
    <>
      <Component meta={logoMeta}>
        <Logo className="w-48 md:w-64" />
      </Component>
      <Component meta={shopPricesMeta}>
        <div className="grid items-start gap-6 md:grid-cols-3">
          <Cell label="one listing per row, with shop links">
            <ShopPrices prices={listings} />
          </Cell>
          <Cell label="many shops">
            <ShopPrices prices={manyShops} />
          </Cell>
          <Cell label="empty">
            <ShopPrices prices={[]} />
          </Cell>
        </div>
      </Component>
      <Component meta={resultTileMeta}>
        <div className="grid grid-cols-2 items-start gap-3 md:grid-cols-3 md:gap-4 lg:grid-cols-4 xl:grid-cols-5">
          <Cell label="longest name, link">
            <ResultTile
              name="Asmoranomardicadaistinaculdacar"
              printing="MH2 #186"
              href="#components"
              prices={listings.slice(0, 1)}
            />
          </Cell>
          <Cell label="many shops, no link">
            <ResultTile name="Llanowar Elves" printing="DOM #168" prices={manyShops} />
          </Cell>
          <Cell label="no shops">
            <ResultTile
              name="Lightning Strike"
              printing="M19 #152"
              href="#components"
              prices={[]}
            />
          </Cell>
        </div>
      </Component>
    </>
  );
}
