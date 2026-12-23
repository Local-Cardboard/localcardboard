import { ShapeSample } from "./readout";

export function Shape() {
  return (
    <>
      <div className="grid gap-4 border-t border-border py-6 sm:grid-cols-4">
        <ShapeSample className="rounded-inner border border-border-strong" name="inner" />
        <ShapeSample className="rounded-control border border-border-strong" name="control" />
        <ShapeSample className="rounded-panel border border-border-strong" name="panel" />
        <ShapeSample className="rounded-card-image bg-surface-sunken" name="card-image" />
      </div>
      <div className="grid items-start gap-4 border-t border-border py-6 sm:grid-cols-2">
        <div className="rounded-control border border-border-strong bg-surface-raised p-1">
          <ShapeSample
            className="rounded-inner bg-surface-inverse text-content-inverse"
            name="inner in control, as in the search bar"
          />
        </div>
        <div className="rounded-panel border border-border bg-surface-raised p-3">
          <ShapeSample
            className="rounded-control bg-surface-shops text-content-on-shops"
            name="control in panel, as in a result tile"
          />
        </div>
      </div>
      <div className="grid gap-12 border-t border-border px-4 py-12 sm:grid-cols-2">
        <ShapeSample className="rounded-control bg-surface-raised shadow-menu" name="shadow-menu" />
        <ShapeSample className="rounded-panel bg-surface-raised shadow-modal" name="shadow-modal" />
      </div>
    </>
  );
}
