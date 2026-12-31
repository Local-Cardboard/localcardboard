import { MotionSample } from "./readout";

export function Motion() {
  return (
    <div className="grid border-y border-border sm:grid-cols-3">
      <MotionSample
        name="feedback: hover, press and focus"
        className="h-24 rounded-control transition-colors duration-feedback ease-feedback"
        still="bg-surface-sunken"
        moved="bg-accent"
      />
      <MotionSample
        name="modal: the card modal opening and closing"
        className="h-24 rounded-panel bg-surface-inverse transition duration-modal ease-modal"
        still="scale-100 opacity-100"
        moved="scale-95 opacity-0"
      />
      <MotionSample
        name="flip: turning over a two-sided card"
        className="h-24 rounded-panel bg-accent transition duration-flip ease-flip"
        still="rotate-y-0"
        moved="rotate-y-180"
      />
    </div>
  );
}
