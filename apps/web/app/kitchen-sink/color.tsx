import type { readTokens } from "../../scripts/ds-tokens.ts";
import { BorderSample, Fill, TextSample } from "./readout";

const surfaces = ["bg-surface", "bg-surface-raised", "bg-surface-sunken"];

type Colors = ReturnType<typeof readTokens>["colors"];

export function Color({ colors }: { colors: Colors }) {
  const { light, dark, ...scales } = colors;
  const used = new Set([...Object.values(light), ...Object.values(dark)]);
  return (
    <>
      <div className="grid border-t border-border lg:grid-cols-2">
        {surfaces.map((surface) => (
          <div key={surface} className={`grid gap-3 border-b border-border p-4 ${surface}`}>
            <Fill name={surface.slice(3)} />
            {surface === "bg-surface-raised" && (
              <TextSample className="font-semibold text-content-open">Open now</TextSample>
            )}
            <TextSample className="text-content-primary">
              Lightning Bolt is in stock at Lantern Games.
            </TextSample>
            <TextSample className="text-content-secondary">
              2 of 5 shops have reported stock. Stock at the others is unknown.
            </TextSample>
            <TextSample className="text-label text-content-tertiary">
              Pictured printing · CLU #141
            </TextSample>
            <TextSample className="text-danger">
              Live search is unavailable. Try again or switch to mock data.
            </TextSample>
            <div className="grid grid-cols-2 gap-3">
              <BorderSample className="border-border" name="border" />
              <BorderSample className="border-border-strong" name="border-strong" />
            </div>
          </div>
        ))}
        <div className="grid content-start gap-3 bg-surface-shops p-4 text-content-on-shops">
          <Fill name="surface-shops" />
          <TextSample className="text-content-on-shops">Lantern Games has 3 copies.</TextSample>
          <TextSample className="text-content-on-shops-secondary">Near Mint, nonfoil</TextSample>
        </div>
        <div className="grid gap-3 bg-surface-inverse p-4 text-content-inverse">
          <Fill name="surface-inverse" />
          <TextSample className="text-content-inverse">Search</TextSample>
        </div>
        <div className="grid gap-3 bg-accent p-4 text-content-on-accent">
          <Fill name="accent" />
          <TextSample className="text-content-on-accent">3 matches</TextSample>
        </div>
        <div className="grid gap-3 bg-surface-raised-hover p-4">
          <Fill name="surface-raised-hover" />
          <TextSample className="text-content-primary">Close</TextSample>
        </div>
        <div className="grid gap-3 bg-surface-inverse-hover p-4 text-content-inverse">
          <Fill name="surface-inverse-hover" />
          <TextSample className="text-content-inverse">Search</TextSample>
        </div>
        <div className="relative bg-surface p-4">
          <p>Lightning Bolt is in stock at Lantern Games.</p>
          <p className="absolute inset-0 grid place-items-end bg-backdrop p-1 text-label text-content-on-accent">
            <span className="bg-accent px-2">backdrop over the page</span>
          </p>
        </div>
      </div>

      <h3 className="mt-8 text-heading">Nested as on the site</h3>
      <div className="mt-4 border-y border-border py-4">
        <Fill name="Page" />
        <div className="mt-4 grid max-w-2xl gap-4 rounded-panel bg-surface-raised p-4 shadow-modal sm:grid-cols-2">
          <div className="grid aspect-63/88 place-content-center rounded-card-image bg-surface-sunken">
            <Fill name="Card image" />
          </div>
          <div className="grid content-start gap-4">
            <Fill name="Card modal" />
            <div className="rounded-control bg-surface-shops p-3 text-content-on-shops">
              <Fill name="Shop prices" />
            </div>
          </div>
        </div>
      </div>

      <h3 className="mt-8 text-heading">Scales</h3>
      <p className="text-label text-content-tertiary">An empty dot marks a step no role uses.</p>
      {Object.entries(scales).map(([name, scale]) => (
        <div key={name} className="mt-4">
          <p className="text-label">{name}</p>
          <div className="flex h-12">
            {Object.entries(typeof scale === "string" ? { [name]: scale } : scale).map(
              ([step, value]) => (
                <div key={step} className="grow" style={{ background: String(value) }}>
                  {!used.has(String(value)) && (
                    <span className="m-1 block size-2 rounded-full border border-border-strong" />
                  )}
                </div>
              ),
            )}
          </div>
        </div>
      ))}
    </>
  );
}
