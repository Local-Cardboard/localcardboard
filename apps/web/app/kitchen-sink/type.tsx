import { TypeSample } from "./readout";

const prices = ["$1.50", "$14.25", "$111.11", "$888.88", "$—"];

export function Type() {
  return (
    <>
      <TypeSample className="max-w-sm font-title text-name">Lightning Bolt</TypeSample>
      <TypeSample className="max-w-sm font-title text-title">
        Asmoranomardicadaistinaculdacar and Lim-Dûl’s Vault
      </TypeSample>
      <TypeSample className="max-w-sm text-heading">
        Shops near you with a matching copy of this card in stock
      </TypeSample>
      <TypeSample className="max-w-prose text-body">
        Search counts every listed shop unless you choose an area. A shop can still have the card in
        another finish or condition, and a price we don’t know is shown as a dash, never as zero.
      </TypeSample>
      <TypeSample className="max-w-3xs text-body">
        <ul className="text-end tabular-nums">
          {prices.map((price) => (
            <li key={price}>{price}</li>
          ))}
        </ul>
      </TypeSample>
      <TypeSample className="text-label">Pictured printing · CLU #141 · Near Mint</TypeSample>
    </>
  );
}
