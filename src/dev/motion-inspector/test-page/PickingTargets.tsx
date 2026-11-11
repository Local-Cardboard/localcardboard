// Things that are hard to point at, for the picker (picker.ts). Every target
// carries data-pick; `npm run motion:check` reads which one is outlined.
export function PickingTargets() {
  return (
    <div className="pick">
      {/* Nothing is filled, so only the 1px strokes are painted. */}
      <svg
        className="pick-icon"
        data-pick="icon"
        width="48"
        height="48"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.5"
      >
        <circle data-pick="lens" cx="10" cy="10" r="6" />
        <line data-pick="handle" x1="15" y1="15" x2="21" y2="21" />
        <line data-pick="stroke" x1="3" y1="22" x2="21" y2="22" />
      </svg>

      <div className="pick-tray" data-pick="tray">
        <span className="pick-dot" data-pick="dot" />
        <span className="pick-dot" data-pick="dot-2" />
      </div>

      {/* Caught mid-fade with clicks switched off, over text that has clicks off too. */}
      <div className="pick-slot">
        <span className="pick-under" data-pick="under">
          Under the notice
        </span>
        <div className="pick-fading" data-pick="fading">
          Leaving
        </div>
      </div>

      {/* The covered one has clicks off too: it must still lose to what covers it. */}
      <div className="pick-slot">
        <span className="pick-covered" data-pick="covered">
          Covered
        </span>
        <div className="pick-cover" data-pick="cover">
          Cover
        </div>
      </div>

      {/* Three that can't be seen, each over its own part of the base. */}
      <div className="pick-base" data-pick="base">
        <span className="pick-unseen" data-pick="undisplayed" style={{ display: "none" }} />
        <span
          className="pick-unseen"
          data-pick="hidden"
          style={{ left: 0, visibility: "hidden" }}
        />
        <span className="pick-unseen" data-pick="transparent" style={{ left: 40, opacity: 0 }} />
        <span style={{ opacity: 0 }}>
          <span className="pick-unseen" data-pick="in-transparent" style={{ left: 80 }} />
        </span>
      </div>

      {/* A hairline between two rows: a near miss from either side is the rule's. */}
      <div className="pick-rows">
        <div data-pick="row-above">Above</div>
        <hr className="pick-rule" data-pick="rule" />
        <div data-pick="row-below">Below</div>
      </div>

      {/* The link's box spans both lines; the words before it are the paragraph's. */}
      <p className="pick-wrap" data-pick="wrap-text">
        Words, then <span data-pick="wrap-link">a link that wraps to a second line</span>
      </p>

      {/* A wrapper with clicks off that draws nothing: a way through, never the pick. */}
      <div className="pick-veil" />
    </div>
  );
}
