import { SearchBar } from "../../components/ui/search-bar";
import { searchBarMeta } from "../../components/ui/search-bar.meta";
import { Cell, Component } from "./cell";

const page = "/kitchen-sink";

export function SearchBars() {
  return (
    <Component meta={searchBarMeta}>
      <div className="grid gap-6 md:grid-cols-3">
        <Cell label="empty">
          <SearchBar action={page} />
        </Cell>
        <Cell label="long search">
          <SearchBar
            action={page}
            query='t:creature o:"enters the battlefield" (c:g or c:w) usd<5 include:unstocked'
          />
        </Cell>
        <Cell label="search that can't run">
          <SearchBar
            action={page}
            query="(t:goblin or t:elf"
            invalid
            errorId="search-refusal"
            alert={
              <p id="search-refusal" role="alert" className="text-danger">
                Add the missing closing bracket, then search again.
              </p>
            }
          />
        </Cell>
      </div>
    </Component>
  );
}
