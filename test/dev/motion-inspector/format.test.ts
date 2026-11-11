import { describe, expect, it } from "vitest";
import {
  estimateTokens,
  formatExport,
  inspectLines,
  progressLabel,
  propertyCosts,
  roundValue,
  valueText,
} from "@/dev/motion-inspector/format";
import { pickPending } from "@/dev/motion-inspector/store";
import type { LabelParts } from "@/dev/motion-inspector/names";
import type {
  AnimInfo,
  AnnotationCapture,
  ElementSnap,
  FrameSnapshot,
  SequenceGroup,
  SequenceMotion,
} from "@/dev/motion-inspector/types";

function anim(over: Partial<AnimInfo>): AnimInfo {
  return {
    kind: "css-transition",
    name: "opacity",
    properties: [],
    duration: 500,
    delay: 0,
    endDelay: 0,
    iterations: 1,
    direction: "normal",
    fill: "backwards",
    easing: "linear",
    playState: "paused",
    currentTime: 328,
    playbackRate: 0.25,
    phase: "active",
    timeProgress: 0.656,
    easedProgress: 0.08,
    iteration: 0,
    startedAt: 1000,
    keyframes: [],
    keyframesSource: null,
    ...over,
  };
}

// The menu from HANDOFF's Lapse example.
const opacity = anim({
  name: "opacity",
  easing: "cubic-bezier(0.7, 0, 0.84, 0)",
  properties: [{ property: "opacity", from: "1", to: "0", path: null, current: "0.920123" }],
  keyframes: [
    { offset: 0, easing: "linear", values: { opacity: "1" } },
    { offset: 1, easing: "linear", values: { opacity: "0" } },
  ],
});
const transform = anim({
  name: "transform",
  duration: 160,
  easing: "cubic-bezier(0.19, 1, 0.22, 1)",
  phase: "done",
  easedProgress: 1,
  timeProgress: 1,
  playState: "finished",
  currentTime: 160,
  properties: [
    {
      property: "transform",
      from: "translateY(0px) scale(1)",
      to: "translateY(-4px) scale(0.98)",
      path: null,
      current: "matrix(0.98, 0, 0, 0.98, 0, -4)",
    },
  ],
});

const menu: ElementSnap = {
  label: 'div.menu "Account menu"',
  parts: { key: "menu", tag: "div", id: "", classes: ["menu"], text: "Account menu", nth: 2 },
  tagClass: "div.menu",
  selector: "[data-account-menu]",
  relation: "self",
  rect: { x: 155.2, y: 48, width: 165, height: 102.4 },
  anims: [opacity, transform],
  transitionConfig:
    "opacity 500ms cubic-bezier(0.7, 0, 0.84, 0), transform 160ms cubic-bezier(0.19, 1, 0.22, 1)",
  animationConfig: null,
};

const pulse: ElementSnap = {
  ...menu,
  label: "span.sync-dot",
  parts: { key: "dot", tag: "span", id: "", classes: ["sync-dot"], text: "", nth: 1 },
  tagClass: "span.sync-dot",
  selector: "section.section > span.sync-dot",
  relation: "page",
  anims: [
    anim({
      kind: "css-animation",
      name: "pulse",
      iterations: "infinite",
      easing: "ease-in-out",
      properties: [
        { property: "opacity", from: "1", to: "1", path: ["1", "0.35", "1"], current: "0.5" },
      ],
    }),
  ],
};

const frame = (over: Partial<FrameSnapshot> = {}): FrameSnapshot => ({
  virtualTime: 5000,
  speed: 0.25,
  frozen: true,
  frameTime: 328,
  elements: [{ ...menu, relation: "page" }],
  ambient: [pulse],
  trackedElements: 4,
  interaction: { hovered: 'button.trigger "Account"', focused: 'button.trigger "Account"' },
  ...over,
});

const capture: AnnotationCapture = {
  id: "1794208809825",
  comment: "feels heavy on the way out",
  element: "Account menu",
  elementPath: ".header > .account > .menu",
  sourceFile: "src/components/AccountMenu.tsx:37",
  reactComponents: "<App> <AccountMenu>",
  capturedAt: "click",
  target: menu,
  snapshot: frame({ elements: [menu] }),
};

// Ronny, Nov 10, 2026: the text he selected for a text-selection note comes back.
describe("formatExport, a note on selected text", () => {
  const withSelection = (selectedText: string, withCapture = true) =>
    formatExport({
      frame: frame(),
      detail: "moderate",
      annotations: [
        { number: 1, comment: "tighten this", selectedText, capture: withCapture ? capture : null },
      ],
    });

  it("quotes the selected text in the note's block, after its element", () => {
    expect(withSelection("Sign in to save decks")).toMatch(
      /- Element: [^\n]*\n- Selected text: "Sign in to save decks"\n/,
    );
  });

  it("keeps it for a note with no capture, and cuts a long selection at 200 characters", () => {
    expect(withSelection("Sign in", false)).toContain('- Selected text: "Sign in"');
    const long = withSelection("a".repeat(300));
    expect(long).toContain(`- Selected text: "${"a".repeat(199)}…"`);
  });

  it("prints nothing extra for a note with no selection", () => {
    expect(withSelection("")).not.toContain("Selected text");
  });
});

// Greptile on #267: a note on several elements must still name them all.
describe("formatExport, a multi-select note", () => {
  const text = formatExport({
    frame: frame(),
    detail: "moderate",
    annotations: [
      {
        number: 1,
        comment: "these two",
        capture: { ...capture, element: "2 elements: div.row, div.row", multi: true },
      },
    ],
  });

  it("names the whole selection, then the one element its motion was read from", () => {
    expect(text).toContain("- Elements: 2 elements: div.row, div.row");
    expect(text).toContain('- Motion read from: div.menu "Account menu" — [data-account-menu]');
    expect(text).not.toContain("- Element: ");
  });
});

const ANNOTATIONS_HEADING = "## Annotations (user feedback pinned to elements at timeline moments)";

describe("formatExport (moderate)", () => {
  const text = formatExport({
    frame: frame(),
    detail: "moderate",
    annotations: [{ number: 1, comment: capture.comment, capture }],
  });

  it("writes the Lapse annotation entry", () => {
    expect(text).toContain(
      [
        '### 1. "feels heavy on the way out" — at 328ms (frozen at 0.25×)',
        '- Element: div.menu "Account menu" — [data-account-menu]',
        "- React components: <App> <AccountMenu>",
        "- Source: src/components/AccountMenu.tsx:37",
        "- Position: 165×102 at (155, 48) viewport, in its 328ms state",
        "- Animation state at 328ms:",
        "  - opacity (500ms cubic-bezier(0.7, 0, 0.84, 0) @ 8%)",
        "  - opacity: 0.92 [1 → 0]",
        "  - transform (160ms cubic-bezier(0.19, 1, 0.22, 1) @ done)",
        "  - transform: translateY(-4px) scale(0.98) [translateY(0px) scale(1) → translateY(-4px) scale(0.98)]",
      ].join("\n"),
    );
  });

  it("has the header, interaction state and element section", () => {
    expect(text.startsWith("# Animation State at 328ms (frozen at 0.25×, no recording)\n")).toBe(
      true,
    );
    expect(text).toContain(
      'Interaction state:\n- Hovered: button.trigger "Account"\n- Focused: button.trigger "Account"',
    );
    expect(text).toContain(
      '## div.menu "Account menu" — [data-account-menu]\n\nTransitions: opacity 500ms cubic-bezier(0.7, 0, 0.84, 0)\n\n- opacity: 0.92 [1 → 0] (500ms cubic-bezier(0.7, 0, 0.84, 0) @ 8%)',
    );
  });

  it("leaves finished animations out of element sections at moderate", () => {
    const section = text.slice(text.indexOf('## div.menu "Account menu"'));
    expect(section).not.toContain("transform");
  });

  it("summarizes ambient animations", () => {
    expect(text).toContain(
      "…plus 1 ambient animation on 1 uninvolved element — filter 'active' or 'all animations' lists them.",
    );
  });
});

describe("formatExport (other levels)", () => {
  const input = { frame: frame(), annotations: [{ number: 1, comment: capture.comment, capture }] };

  it("brief: one line per annotation, withheld note, element list", () => {
    const text = formatExport({ ...input, detail: "brief" });
    expect(text).toContain(
      '- 1. "feels heavy on the way out" @ 328ms — [data-account-menu]: opacity @ 8%; transform @ done',
    );
    expect(text).toContain(
      'Interaction state: hovered button.trigger "Account", focused button.trigger "Account"',
    );
    expect(text).toContain("> Withheld at brief detail: elements (4 tracked)");
    expect(text).toContain(
      '- div.menu "Account menu" — [data-account-menu]: opacity @ 8%; transform @ done',
    );
  });

  it("detailed adds timing details and the config; granular adds keyframes", () => {
    const detailed = formatExport({ ...input, detail: "detailed" });
    expect(detailed).toContain(
      "delay 0ms · 1 iteration · normal · fill backwards · paused · currentTime 328ms · rate 0.25× · time 66%",
    );
    expect(detailed).toContain("Transition config: opacity 500ms");
    expect(detailed).not.toContain("keyframes:");
    const granular = formatExport({ ...input, detail: "granular" });
    expect(granular).toContain("keyframes: 0% {opacity: 1} linear → 100% {opacity: 0} linear");
    expect(granular).toContain("…plus 1 ambient animation");
  });

  it("notes relations and keyframe paths", () => {
    const child = { ...pulse, relation: "child" as const };
    const c = { ...capture, snapshot: frame({ elements: [menu, child] }) };
    const text = formatExport({
      frame: frame(),
      detail: "moderate",
      annotations: [{ number: 1, comment: "x", capture: c }],
    });
    expect(text).toContain("  - pulse (500ms ease-in-out @ 8%) (on child span.sync-dot)");
    expect(text).toContain("  - opacity: 0.5 [1 → 0.35 → 1]");
    const brief = formatExport({
      frame: frame(),
      detail: "brief",
      annotations: [{ number: 1, comment: "x", capture: c }],
    });
    expect(brief).toContain("opacity @ 8% (on child)");
  });

  it("an annotation with nothing animating prints the element, its components and source, and the comment only", () => {
    const idle = { ...menu, anims: [] };
    const c = {
      ...capture,
      target: idle,
      snapshot: frame({ elements: [], frameTime: null, frozen: false, speed: 1 }),
    };
    const at = (detail: "moderate" | "detailed") =>
      formatExport({
        frame: frame(),
        detail,
        annotations: [{ number: 2, comment: "lift", capture: c }],
      });
    expect(at("moderate")).toContain(
      [
        ANNOTATIONS_HEADING,
        "",
        '### 2. "lift"',
        '- Element: div.menu "Account menu" — [data-account-menu]',
        "- React components: <App> <AccountMenu>",
        "- Source: src/components/AccountMenu.tsx:37",
        "",
        "Interaction state:",
      ].join("\n"),
    );
    // Detailed adds where it was and the motion it is set up for (a finished hover's transition).
    const detailed = at("detailed");
    expect(detailed).toContain('### 2. "lift" — no running animation (live at 1×)');
    expect(detailed).toContain("- Animation state: nothing animating at the click");
    expect(detailed).toContain(
      "- Transitions: opacity 500ms cubic-bezier(0.7, 0, 0.84, 0), transform 160ms",
    );
  });

  it("handles annotations without a capture and empty frames", () => {
    const text = formatExport({
      frame: frame({ elements: [], ambient: [], frameTime: null, frozen: false, speed: 1 }),
      detail: "moderate",
      annotations: [],
    });
    expect(text).toBe(
      '# Animation State (live at 1×, no recording)\n\nInteraction state:\n- Hovered: button.trigger "Account"\n- Focused: button.trigger "Account"\n\nNothing is animating at this frame.\n',
    );
    const missing = formatExport({
      frame: frame(),
      detail: "moderate",
      annotations: [{ number: 3, comment: "old", capture: null }],
    });
    expect(missing).toContain('### 3. "old" — no animation capture');
  });
});

describe("helpers", () => {
  it("rounds numbers inside CSS values", () => {
    expect(roundValue("matrix(0.979999, 0, 0, 0.98, 0, -4.0001)", 2)).toBe(
      "matrix(0.98, 0, 0, 0.98, 0, -4)",
    );
    expect(roundValue("-0.0001", 2)).toBe("0");
    expect(roundValue("rgba(0, 0, 0, 0.1)", 2)).toBe("rgba(0, 0, 0, 0.1)");
  });

  it("labels progress", () => {
    expect(progressLabel(anim({ phase: "upcoming" }))).toBe("upcoming");
    expect(progressLabel(anim({ phase: "done" }))).toBe("done");
    expect(progressLabel(anim({ easedProgress: 0.084 }))).toBe("8%");
    expect(progressLabel(anim({ kind: "js" }))).toBe("JS");
  });

  it("estimates tokens", () => {
    expect(estimateTokens("x".repeat(1360))).toBe(340);
  });

  it("matches an annotation to the click just before it", () => {
    const pending = [{ stamp: 100 }, { stamp: 5000 }, { stamp: 5003 }, { stamp: 9000 }];
    expect(pickPending(pending, 5004)).toEqual({ stamp: 5003 });
    expect(pickPending(pending, 5003)).toEqual({ stamp: 5003 });
    expect(pickPending(pending, 4999)).toBeNull(); // 100 is too old
    expect(pickPending([], 1)).toBeNull();
  });
});

describe("formatExport (a moment of a recording)", () => {
  const rec = { time: 328, duration: 620 };
  const recCapture: AnnotationCapture = {
    ...capture,
    snapshot: frame({ elements: [menu], recording: rec }),
  };
  const text = formatExport({
    frame: frame({ recording: rec }),
    detail: "moderate",
    annotations: [{ number: 1, comment: recCapture.comment, capture: recCapture }],
  });

  it("uses Lapse's header and annotation line", () => {
    expect(text.startsWith("# Animation State at 328ms into 620ms recording\n")).toBe(true);
    expect(text).toContain(
      '### 1. "feels heavy on the way out" — at 328ms\n- Element: div.menu "Account menu" — [data-account-menu]',
    );
    expect(text).toContain("- Position: 165×102 at (155, 48) viewport, in its 328ms state");
  });

  it("brief keeps the @ time", () => {
    const brief = formatExport({
      frame: frame({ recording: rec }),
      detail: "brief",
      annotations: [{ number: 1, comment: recCapture.comment, capture: recCapture }],
    });
    expect(brief.startsWith("# Animation State at 328ms into 620ms recording\n")).toBe(true);
    expect(brief).toContain(
      '- 1. "feels heavy on the way out" @ 328ms — [data-account-menu]: opacity @ 8%; transform @ done',
    );
  });
});

describe("ambient filter", () => {
  const base = { frame: frame(), detail: "moderate" as const, annotations: [] };
  it("'all animations' lists loops too", () => {
    const all = formatExport({ ...base, filter: "all" });
    expect(all).toContain(
      "## Ambient animations (filter: all animations)\n\n- span.sync-dot — section.section > span.sync-dot: opacity @ 8%",
    );
  });
  it("'active' skips loops and says so", () => {
    const active = formatExport({ ...base, filter: "active" });
    expect(active).toContain(
      "## Ambient animations (filter: active)\n\n- none active at this frame",
    );
    expect(active).toContain(
      "…plus 1 looping or finished animation — filter 'all animations' lists them.",
    );
  });
});

// A take's Sequence, as sequence.ts builds it.
const partsOf = (key: string, tag: string, classes: string[], text = "", nth = 1): LabelParts => ({
  key,
  tag,
  id: "",
  classes,
  text,
  nth,
});
const motion = (
  over: Partial<SequenceMotion> & Pick<SequenceMotion, "element">,
): SequenceMotion => ({
  kind: "css-transition",
  properties: [{ property: "opacity", from: "0", to: "1", path: null }],
  start: 211,
  end: 411,
  duration: 200,
  easing: "ease-out",
  delay: 0,
  running: false,
  ...over,
});
const undoButton = partsOf("undo", "button", ["undo"], "Undo");
const undoClick: SequenceGroup = {
  at: 211,
  input: { kind: "click", element: undoButton, grade: "handler" },
  motions: [
    motion({
      element: partsOf("notice", "div", ["search-bar-module__BvPSCq__notice"]),
      properties: [{ property: "opacity", from: "1", to: "0", path: null }],
      end: 331,
      duration: 120,
      rule: { selector: ".notice", file: "search-bar.module.css" },
    }),
    motion({
      element: partsOf("row1", "li", ["row"], "Row 1", 1),
      end: 561,
      stagger: { count: 6, spacing: 30 },
    }),
    motion({
      element: partsOf("line", "button", ["line"], "", 2),
      mounted: true,
      properties: [
        { property: "opacity", from: "0", to: "1", path: null },
        { property: "transform", from: "translateY(-4.0001px)", to: "none", path: null },
      ],
      start: 261,
      end: 461,
      easing: "cubic-bezier(0.2, 0, 0, 1)",
      delay: 50,
      running: true,
    }),
  ],
};
const timerToast: SequenceGroup = {
  at: 3000,
  input: null,
  motions: [
    motion({
      element: partsOf("badge", "span", ["badge"], "5"),
      kind: "css-animation",
      animation: "search-bar-module__BvPSCq__pop",
      properties: [{ property: "transform", from: "scale(0.6)", to: "none", path: null }],
      start: 3000,
      end: 3120,
      duration: 180,
      interrupted: true,
    }),
  ],
};
const takeFrame = (over: Partial<FrameSnapshot> = {}) =>
  frame({ recording: { time: 328, duration: 4000 }, ...over });

describe("the Sequence", () => {
  it("prints what moved, in order, under the input that set it off, in place of the Triggers section", () => {
    const text = formatExport({
      frame: takeFrame(),
      sequence: { groups: [undoClick, timerToast], trimmed: null },
      detail: "moderate",
      annotations: [],
    });

    expect(text).toContain(
      `- Focused: button.trigger "Account"

## Sequence (evidence-graded, not causation claims)

- 211ms click button.undo "Undo" (handler)
  - 211–331ms div.notice: opacity 1 → 0 (120ms ease-out) — set by .notice in search-bar.module.css
  - 211–561ms 6 × li.row, 30ms apart: opacity 0 → 1 (200ms ease-out)
  - 261–461ms button.line, mounted: opacity 0 → 1; transform translateY(-4px) → none (200ms cubic-bezier(0.2, 0, 0, 1), delay 50ms, still running)
- 3000ms no input in the 1.5s before (timer, network or another animation)
  - 3000–3120ms span.badge "5": transform scale(0.6) → none (pop 180ms ease-out, interrupted)

## div.menu "Account menu"`,
    );
    expect(text).not.toContain("## Triggers");
  });

  it("names an element the Sequence shares with the frame by one label, apart from its siblings", () => {
    const sibling = partsOf("menu-2", "div", ["menu"], "Account menu", 3);
    const text = formatExport({
      frame: takeFrame(),
      sequence: {
        groups: [
          {
            ...undoClick,
            motions: [motion({ element: menu.parts! }), motion({ element: sibling })],
          },
        ],
        trimmed: null,
      },
      detail: "moderate",
      annotations: [],
    });

    expect(text).toContain('  - 211–411ms div.menu:nth-child(2) "Account menu": opacity 0 → 1');
    expect(text).toContain('  - 211–411ms div.menu:nth-child(3) "Account menu": opacity 0 → 1');
    expect(text).toContain('## div.menu:nth-child(2) "Account menu" — [data-account-menu]');
  });

  it("puts a staggered pseudo-element on the label its siblings share", () => {
    const text = formatExport({
      frame: takeFrame(),
      sequence: {
        groups: [
          {
            ...undoClick,
            motions: [
              motion({
                element: partsOf("row1", "li", ["row"], "Row 1", 1),
                pseudo: "::before",
                stagger: { count: 3, spacing: 40 },
              }),
            ],
          },
        ],
        trimmed: null,
      },
      detail: "moderate",
      annotations: [],
    });

    expect(text).toContain(
      "  - 211–411ms 3 × li.row::before, 40ms apart: opacity 0 → 1 (200ms ease-out)",
    );
  });

  it("says siblings that start at once start together", () => {
    const text = formatExport({
      frame: takeFrame(),
      sequence: {
        groups: [
          {
            ...undoClick,
            motions: [
              motion({
                element: partsOf("row5", "li", ["row"], "Row 5", 5),
                stagger: { count: 4, spacing: 0 },
              }),
            ],
          },
        ],
        trimmed: null,
      },
      detail: "moderate",
      annotations: [],
    });

    expect(text).toContain("  - 211–411ms 4 × li.row, together: opacity 0 → 1 (200ms ease-out)");
  });

  it("words a key press, a focus and a pointer that left on the input line", () => {
    const field = partsOf("field", "input", ["field"]);
    const group = (input: SequenceGroup["input"], at: number): SequenceGroup => ({
      at,
      input,
      motions: [
        motion({ element: partsOf("notice", "div", ["notice"]), start: at, end: at + 200 }),
      ],
    });
    const text = formatExport({
      frame: takeFrame(),
      sequence: {
        groups: [
          group({ kind: "keydown", key: " ", element: field, grade: "next frame" }, 100),
          group({ kind: "focus", element: field, grade: "handler" }, 500),
          group({ kind: "unhover", element: field, grade: "async" }, 900),
        ],
        trimmed: null,
      },
      detail: "moderate",
      annotations: [],
    });

    const sequence = text.split("## Sequence")[1]!.split("\n\n")[1]!;
    expect(sequence.match(/^- .*$/gm)).toEqual([
      "- 100ms key Space on input.field (next frame)",
      "- 500ms focus input.field (handler)",
      "- 900ms pointer left input.field (async)",
    ]);
  });

  it("says when it is trimmed, and when nothing moved", () => {
    const text = formatExport({
      frame: takeFrame(),
      sequence: { groups: [], trimmed: { from: 400, to: 1200 } },
      detail: "moderate",
      annotations: [],
    });

    expect(text).toContain(
      "## Sequence, trimmed to 400–1200ms (evidence-graded, not causation claims)\n\n- nothing moved",
    );
  });

  it("prints a script-driven motion with its measured values and duration, labelled measured", () => {
    const box = partsOf("box", "div", ["raf-box"]);
    const run = partsOf("run", "button", ["button"], "Run rAF box");
    const measured = (over: Partial<SequenceMotion>) =>
      motion({ element: box, kind: "js", easing: "", measured: true, ...over });
    const text = formatExport({
      frame: takeFrame(),
      sequence: {
        groups: [
          {
            at: 200,
            input: { kind: "click", element: run, grade: "next frame" },
            motions: [
              measured({
                properties: [
                  {
                    property: "transform",
                    from: "translateX(9.834px)",
                    to: "translateX(200px)",
                    path: null,
                  },
                ],
                start: 216.7,
                end: 1200,
                duration: 983.3,
              }),
              measured({
                properties: [
                  {
                    property: "translate",
                    from: "0px 0px",
                    to: "0px 0px",
                    path: ["0px 0px", "0px -9px", "0px 0px"],
                  },
                ],
                start: 1300,
                end: 1380,
                duration: 80,
                running: true,
              }),
            ],
          },
        ],
        trimmed: null,
      },
      detail: "moderate",
      annotations: [],
    });

    expect(text).toContain(
      `- 200ms click button.button "Run rAF box" (next frame)
  - 217–1200ms div.raf-box: transform translateX(9.83px) → translateX(200px) (983ms, measured)
  - 1300–1380ms div.raf-box: translate 0px 0px → 0px -9px → 0px 0px (80ms, measured, still running)`,
    );
  });

  it("is withheld at brief", () => {
    const text = formatExport({
      frame: takeFrame(),
      sequence: { groups: [undoClick], trimmed: null },
      detail: "brief",
      annotations: [],
    });

    expect(text).not.toContain("Sequence");
    expect(text).not.toContain("button.undo");
  });

  it("a live frame with no take keeps its Triggers section, as before", () => {
    const text = formatExport({
      frame: frame({
        triggers: [
          {
            input: 'click on "Account"',
            at: 0,
            links: [
              {
                change: "data-state changed on Account menu (open → closed)",
                delta: 4,
                grade: "handler",
                started: ["opacity", "transform"],
                on: "Account menu",
              },
            ],
          },
        ],
      }),
      detail: "moderate",
      annotations: [],
    });
    expect(text).toContain(
      '- Focused: button.trigger "Account"\n\n## Triggers (evidence-graded, not causation claims)\n\n- click on "Account" @ 0ms\n  - data-state changed on Account menu (open → closed) (+4ms, handler) → "opacity", "transform" started',
    );
    expect(text).not.toContain("## Sequence");
  });
});

describe("keyframes names", () => {
  const deck: ElementSnap = {
    ...menu,
    anims: [
      anim({
        kind: "css-animation",
        name: "search-bar-module__BvPSCq__deckIn",
        duration: 400,
        easing: "ease-out",
        properties: [{ property: "opacity", from: "0", to: "1", path: null, current: "0.5" }],
        keyframesSource:
          "@keyframes search-bar-module__BvPSCq__deckIn { from { opacity: 0; } to { opacity: 1; } }",
      }),
    ],
  };

  it("prints a CSS module's @keyframes by its local name in the element section", () => {
    const text = formatExport({
      frame: frame({ elements: [deck] }),
      detail: "detailed",
      annotations: [],
    });

    expect(text).toContain("Animations: deckIn 400ms ease-out");
    expect(text).toContain("  - deckIn: delay 0ms");
    expect(text).toContain("  - @keyframes deckIn { from { opacity: 0; } to { opacity: 1; } }");
    expect(text).not.toContain("BvPSCq");
  });

  it("prints it by its local name in an annotation's block too", () => {
    const text = formatExport({
      frame: frame({ elements: [] }),
      detail: "detailed",
      annotations: [
        {
          number: 1,
          comment: "deals too slowly",
          capture: { ...capture, target: deck, snapshot: frame({ elements: [deck] }) },
        },
      ],
    });

    expect(text).toContain("  - deckIn (400ms ease-out @ 8%)");
    expect(text).toContain("    - @keyframes deckIn { from { opacity: 0; } to { opacity: 1; } }");
    expect(text).not.toContain("BvPSCq");
  });
});

describe("performance section", () => {
  it("matches Lapse's layout, with property costs grouped per element", () => {
    const loading: ElementSnap = {
      ...menu,
      label: 'div.row "Loading row"',
      parts: { key: "row", tag: "div", id: "", classes: ["row"], text: "Loading row", nth: 1 },
      tagClass: "div.row",
      relation: "page",
      anims: [
        anim({
          name: "transform",
          properties: [{ property: "transform", from: "a", to: "b", path: null, current: "x" }],
        }),
      ],
    };
    const text = formatExport({
      frame: frame({
        elements: [menu, ...Array.from({ length: 6 }, () => loading)],
        recording: { time: 328, duration: 620 },
        performance: {
          tier: "LoAF",
          speed: 0.25,
          live: false,
          refreshHz: 120,
          longFrames: [],
          dropped: [],
          maxFrameGap: 9,
        },
      }),
      detail: "moderate",
      annotations: [],
    });
    expect(text).toContain(
      [
        "## Performance (LoAF tier, recorded at 0.25×, display 120Hz)",
        "",
        "- No long frames (≥50ms) observed",
        "- No dropped-frame clusters detected",
        '- Animated property costs: div.menu "Account menu" animates opacity (composite), transform (composite); 6 × div.row "Loading row" animates transform (composite)',
      ].join("\n"),
    );
  });

  it("lists long frames and dropped clusters", () => {
    const text = formatExport({
      frame: frame({
        performance: {
          tier: "LoAF",
          speed: 1,
          live: false,
          refreshHz: 60,
          longFrames: [{ at: 120, duration: 84, blocking: 34, script: "onClick (App.tsx)" }],
          dropped: [{ at: 340, frames: 5, span: 90 }],
          maxFrameGap: 40,
        },
        recording: { time: 0, duration: 900, pageLoad: true },
      }),
      detail: "moderate",
      annotations: [],
    });
    expect(
      text.startsWith(
        "# Animation State at 0ms into 900ms recording (page load, from first paint)\n",
      ),
    ).toBe(true);
    expect(text).toContain(
      "- 1 long frame (≥50ms): 84ms @ 120ms (blocking 34ms, onClick (App.tsx))",
    );
    expect(text).toContain("- Dropped-frame clusters: 5 frames over 90ms @ 340ms");
    const brief = formatExport({
      frame: frame({
        performance: {
          tier: "LoAF",
          speed: 1,
          live: false,
          refreshHz: 60,
          longFrames: [],
          dropped: [],
          maxFrameGap: 37,
        },
        recording: { time: 0, duration: 900 },
      }),
      detail: "brief",
      annotations: [],
    });
    expect(brief).toContain(
      "> Frame spacing: recorded frames were up to 37ms apart on this heavy page — scrub granularity is coarser.",
    );
  });
});

describe("names in the copy", () => {
  const lift = anim({
    name: "transform",
    properties: [
      { property: "transform", from: "none", to: "translateY(-2px)", path: null, current: "x" },
    ],
  });
  const card = (nth: number): ElementSnap => ({
    ...menu,
    label: "div.card",
    parts: { key: `card${nth}`, tag: "div", id: "", classes: ["card"], text: "", nth },
    tagClass: "div.card",
    selector: `div.cards > div.card:nth-child(${nth})`,
    relation: "page",
    anims: [lift],
  });

  it("gives five sibling cards five different labels", () => {
    const text = formatExport({
      frame: frame({ elements: [1, 2, 3, 4, 5].map(card), ambient: [] }),
      detail: "moderate",
      annotations: [],
    });
    const titles = text.split("\n").filter((l) => l.startsWith("## div.card"));
    expect(titles).toEqual([1, 2, 3, 4, 5].map((n) => `## div.card:nth-child(${n})`));
  });

  it("names an element the same way in its annotation and in the frame, apart from its siblings", () => {
    const c = { ...capture, target: card(1), snapshot: frame({ elements: [card(1)] }) };
    const text = formatExport({
      frame: frame({ elements: [card(1), card(2)], ambient: [] }),
      detail: "moderate",
      annotations: [{ number: 1, comment: "x", capture: c }],
    });
    expect(text).toContain("- Element: div.card:nth-child(1)\n");
    expect(text).toContain("## div.card:nth-child(1)\n");
    expect(text).toContain("## div.card:nth-child(2)\n");
  });

  it("tells apart only what the copy prints: a card left in the ambient summary adds nothing", () => {
    const text = formatExport({
      frame: frame({ elements: [card(1)], ambient: [card(2)] }),
      detail: "moderate",
      annotations: [],
    });
    expect(text).toContain("## div.card\n");
  });

  it("prints a hook the label already shows once", () => {
    const inside: ElementSnap = {
      ...card(1),
      label: "b#inside",
      parts: { key: "b", tag: "b", id: "inside", classes: [], text: "", nth: 1 },
      selector: "#inside",
    };
    const text = formatExport({
      frame: frame({ elements: [inside], ambient: [] }),
      detail: "moderate",
      annotations: [],
    });
    expect(text).toContain("## b#inside\n");
  });

  it("keeps each moment's own text: a badge that read 5 at the note and 6 in the frame", () => {
    const badge = (text: string, nth: number): ElementSnap => ({
      ...card(nth),
      label: `span.badge "${text}"`,
      parts: { key: `badge${nth}`, tag: "span", id: "", classes: ["badge"], text, nth },
    });
    const c = { ...capture, target: badge("5", 1), snapshot: frame({ elements: [badge("5", 1)] }) };
    const text = formatExport({
      frame: frame({ elements: [badge("6", 1), badge("6", 2)], ambient: [] }),
      detail: "moderate",
      annotations: [{ number: 1, comment: "x", capture: c }],
    });
    expect(text).toContain('- Element: span.badge:nth-child(1) "5"\n');
    expect(text).toContain('## span.badge:nth-child(1) "6"\n');
    expect(text).toContain('## span.badge:nth-child(2) "6"\n');
  });

  it("never names an element by its text alone in the performance line", () => {
    const badge: ElementSnap = {
      ...card(1),
      label: 'span.badge "5"',
      parts: {
        key: "badge",
        tag: "span",
        id: "",
        classes: ["search-bar-module__BvPSCq__badge"],
        text: "5",
        nth: 2,
      },
    };
    const text = formatExport({
      frame: frame({
        elements: [badge],
        ambient: [],
        performance: {
          tier: "LoAF",
          speed: 1,
          live: true,
          refreshHz: 60,
          longFrames: [],
          dropped: [],
          maxFrameGap: 9,
        },
      }),
      detail: "moderate",
      annotations: [],
    });
    expect(text).toContain(
      '- Animated property costs: span.badge "5" animates transform (composite)',
    );
  });

  it("prints a capture saved before labels had parts by its saved label", () => {
    const old: ElementSnap = {
      ...menu,
      parts: undefined,
      label: "[data-account-menu] Account menu div.menu",
    };
    const c = { ...capture, target: old };
    const text = formatExport({
      frame: frame(),
      detail: "moderate",
      annotations: [{ number: 1, comment: "x", capture: c }],
    });
    expect(text).toContain("- Element: [data-account-menu] Account menu div.menu\n");
  });
});

// ---- values (#259) ----

describe("values as translate, scale and rotate", () => {
  it("prints a plain move as its translate", () => {
    expect(valueText("matrix(1, 0, 0, 1, 0, -6.29)", 2)).toBe("translateY(-6.29px)");
    expect(valueText("matrix(1, 0, 0, 1, 12.3456, 0)", 2)).toBe("translateX(12.35px)");
    expect(valueText("matrix(1, 0, 0, 1, 3, -4)", 2)).toBe("translate(3px, -4px)");
  });

  it("keeps the turn when one axis is scaled to nothing", () => {
    // rotate(30deg) scaleX(0), as the browser computes it (Greptile on #267).
    expect(valueText("matrix(0, 0, -0.5, 0.866025, 0, 0)", 2)).toBe("rotate(30deg) scaleX(0)");
  });

  it("prints a move with a scale, or with a turn, as translate plus scale or rotate, rounded", () => {
    expect(valueText("matrix(0.979999, 0, 0, 0.98, 0, -4.0001)", 2)).toBe(
      "translateY(-4px) scale(0.98)",
    );
    expect(valueText("matrix(1.5, 0, 0, 0.5, 2, 0)", 2)).toBe("translateX(2px) scale(1.5, 0.5)");
    expect(valueText("matrix(0.866025, 0.5, -0.5, 0.866025, 10, -3.3333)", 2)).toBe(
      "translate(10px, -3.33px) rotate(30deg)",
    );
    expect(valueText("matrix(1.41421, -1.41421, 1.41421, 1.41421, 0, 0)", 2)).toBe(
      "rotate(-45deg) scale(2)",
    );
    expect(valueText("matrix(-1, 0, 0, 1, 0, 0)", 2)).toBe("scaleX(-1)");
  });

  it("prints a scale to nothing, a slight turn and a half turn as they read", () => {
    expect(valueText("matrix(0, 0, 0, 0, 0, -4)", 2)).toBe("translateY(-4px) scale(0)");
    expect(valueText("matrix(1, 0, 0, 0, 0, 0)", 2)).toBe("scaleY(0)");
    expect(valueText("matrix(0.99998, 0.00349, -0.00349, 0.99998, 0, 0)", 2)).toBe(
      "rotate(0.2deg)",
    );
    expect(valueText("matrix(-1, 1.22465e-16, -1.22465e-16, -1, 0, 0)", 2)).toBe("rotate(180deg)");
  });

  it("rounds a number the browser writes with an exponent", () => {
    expect(valueText("matrix(1, 0, 0, 1, 1e-7, -3)", 2)).toBe("translateY(-3px)");
    expect(valueText("matrix(-1, 5e-7, 5e-7, 1, 0, 0)", 2)).toBe("scaleX(-1)");
  });

  it("prints the identity matrix as none", () => {
    expect(valueText("matrix(1, 0, 0, 1, 0, 0)", 2)).toBe("none");
    expect(valueText("matrix(1, 0, 0, 1, 0.0001, -0.0001)", 2)).toBe("none");
  });

  it("prints a skew and a matrix3d as they are", () => {
    expect(valueText("matrix(1, 0, 0.5, 1, 0, 0)", 2)).toBe("matrix(1, 0, 0.5, 1, 0, 0)");
    const m3d = "matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -4, 0, 1)";
    expect(valueText(m3d, 2)).toBe(m3d);
  });

  it("rounds any other value as before", () => {
    expect(valueText("0.920123", 2)).toBe("0.92");
    expect(valueText("rgba(0, 0, 0, 0.1)", 2)).toBe("rgba(0, 0, 0, 0.1)");
  });

  const drop = anim({
    name: "transform",
    duration: 150,
    properties: [
      {
        property: "transform",
        from: "translateY(-4px)",
        to: "none",
        path: null,
        current: "matrix(1, 0, 0, 1, 0, -3.1)",
      },
    ],
  });
  const card: ElementSnap = { ...menu, anims: [drop], relation: "page" };

  it("prints the copy's current value that way, and the keyframe range as authored", () => {
    const text = formatExport({
      frame: frame({ elements: [card] }),
      detail: "moderate",
      annotations: [],
    });
    expect(text).toContain("- transform: translateY(-3.1px) [translateY(-4px) → none] (150ms");
    expect(text).not.toContain("matrix(");
  });

  it("prints the inspect card's value the same way", () => {
    expect(inspectLines(card)[0]).toBe("transform: translateY(-3.1px) [translateY(-4px) → none]");
  });
});

// ---- One block per annotation (#264): the copy is ours alone ----
describe("formatExport: one block per annotation", () => {
  const page = { path: "/motion-test", width: 1200, height: 900, density: 2 };

  it("the header carries the page, the viewport size and the screen density", () => {
    const text = formatExport({ frame: frame(), detail: "brief", annotations: [], page });
    expect(text.split("\n").slice(0, 2)).toEqual([
      "# Animation State at 328ms (frozen at 0.25×, no recording)",
      "Page: /motion-test · viewport 1200×900 · density 2×",
    ]);
    const zoomed = formatExport({
      frame: frame(),
      detail: "moderate",
      annotations: [],
      page: { ...page, width: 960, height: 720, density: 2.5 },
    });
    expect(zoomed).toContain("\nPage: /motion-test · viewport 960×720 · density 2.5×\n");
  });
});

describe("formatExport: two annotations, two blocks", () => {
  // A menu item that isn't moving itself, in the closing menu it rides in.
  const item: ElementSnap = {
    ...menu,
    label: 'button.menu-item "Profile"',
    parts: { key: "item", tag: "button", id: "", classes: ["menu-item"], text: "Profile", nth: 1 },
    tagClass: "button.menu-item",
    selector: "[role=menuitem]",
    anims: [],
  };
  const second: AnnotationCapture = {
    ...capture,
    id: "2",
    comment: "the item fades with it",
    sourceFile: "src/components/AccountMenu.tsx:52",
    reactComponents: "<App> <AccountMenu> <MenuItem>",
    target: item,
    snapshot: frame({ elements: [{ ...menu, relation: "ancestor" }] }),
  };
  const text = formatExport({
    frame: frame(),
    detail: "moderate",
    annotations: [
      { number: 1, comment: capture.comment, capture },
      { number: 2, comment: second.comment, capture: second },
    ],
  });
  const block = (n: number) => {
    const from = text.indexOf(`### ${n}. `);
    const to = text.indexOf("\n\n", from);
    return text.slice(from, to === -1 ? undefined : to);
  };

  it("prints each comment once, in its own block", () => {
    expect(text.split('"feels heavy on the way out"').length).toBe(2);
    expect(text.split('"the item fades with it"').length).toBe(2);
  });

  it("each block holds its moment, element, component trail, source file and motion", () => {
    expect(block(1).split("\n").slice(0, 4)).toEqual([
      '### 1. "feels heavy on the way out" — at 328ms (frozen at 0.25×)',
      '- Element: div.menu "Account menu" — [data-account-menu]',
      "- React components: <App> <AccountMenu>",
      "- Source: src/components/AccountMenu.tsx:37",
    ]);
    expect(block(1)).toContain("  - opacity: 0.92 [1 → 0]");
    expect(block(2).split("\n").slice(0, 4)).toEqual([
      '### 2. "the item fades with it" — at 328ms (frozen at 0.25×)',
      '- Element: button.menu-item "Profile" — [role=menuitem]',
      "- React components: <App> <AccountMenu> <MenuItem>",
      "- Source: src/components/AccountMenu.tsx:52",
    ]);
    // The motion of the group it rides in.
    expect(block(2)).toContain(
      '  - opacity (500ms cubic-bezier(0.7, 0, 0.84, 0) @ 8%) (on ancestor div.menu "Account menu")',
    );
  });
});

// ---- the stylesheet rule behind each motion (#260) ----
describe("the stylesheet rule", () => {
  const lift = anim({
    name: "transform",
    duration: 150,
    easing: "ease-out",
    properties: [
      { property: "transform", from: "none", to: "translateY(-2px)", path: null, current: "none" },
    ],
  });
  const card = (anims: AnimInfo[]): ElementSnap => ({
    ...menu,
    label: "div.card",
    parts: { key: "card", tag: "div", id: "", classes: ["card"], text: "", nth: 1 },
    selector: "div.card",
    anims,
  });
  const copyOf = (el: ElementSnap) =>
    formatExport({
      frame: frame({ elements: [el], ambient: [] }),
      detail: "moderate",
      annotations: [
        {
          number: 1,
          comment: "lift",
          capture: { ...capture, target: el, snapshot: frame({ elements: [el] }) },
        },
      ],
    });

  it("names a global rule by its selector alone, on the element's line and the annotation's", () => {
    const text = copyOf(card([{ ...lift, rule: { selector: ".card", file: null } }]));
    expect(text).toContain("Transitions: transform 150ms ease-out — set by .card\n");
    expect(text).toContain("  - transform (150ms ease-out @ 8%) — set by .card\n");
  });

  it("names a CSS module's file", () => {
    const rule = { selector: ".line:hover", file: "search-bar.module.css" };
    expect(copyOf(card([{ ...lift, rule }]))).toContain(
      "Transitions: transform 150ms ease-out — set by .line:hover in search-bar.module.css\n",
    );
  });

  it("names each motion's rule when the element's motions come from different rules", () => {
    const fade = anim({
      name: "opacity",
      easing: "ease-out",
      rule: { selector: ".card", file: null },
    });
    const text = copyOf(card([fade, { ...lift, rule: { selector: ".card:hover", file: null } }]));
    expect(text).toContain(
      "Transitions: opacity 500ms ease-out (set by .card), transform 150ms ease-out (set by .card:hover)\n",
    );
  });

  it("puts the rule after the element's relation", () => {
    const text = copyOf({
      ...card([{ ...lift, rule: { selector: ".menu", file: null } }]),
      relation: "ancestor",
    });
    expect(text).toContain(
      "  - transform (150ms ease-out @ 8%) (on ancestor div.card) — set by .menu\n",
    );
  });

  it("prints nothing extra when no rule was found", () => {
    const text = copyOf(card([{ ...lift, rule: null }, anim({ kind: "waapi", name: "slide" })]));
    expect(text).toContain("Transitions: transform 150ms ease-out\n");
    expect(text).toContain("Web Animations: slide 500ms linear\n");
    expect(text).not.toContain("set by");
  });
});

// From Ronny's first paste of a slice 3 copy (Nov 10, 2026).
describe("formatExport, from Ronny's try of slice 3", () => {
  it("groups alike elements whatever order their properties come in", () => {
    const card = (key: string, properties: string[]): ElementSnap => ({
      ...menu,
      label: "g.card",
      parts: partsOf(key, "g", ["card"]),
      anims: properties.map((property) =>
        anim({
          name: property,
          properties: [{ property, current: "1", from: "0", to: "1", path: null }],
        }),
      ),
    });
    const elements = [card("a", ["transform", "opacity"]), card("b", ["opacity", "transform"])];

    expect(propertyCosts(elements)).toBe(
      "2 × g.card animates opacity (composite), transform (composite)",
    );
  });

  it("says how many times a repeating animation runs, so its span adds up", () => {
    // deckIn 400ms, twice: 3038–3838ms.
    const text = formatExport({
      frame: takeFrame(),
      detail: "moderate",
      annotations: [],
      sequence: {
        trimmed: null,
        groups: [
          {
            at: 2898,
            input: { kind: "click", element: undoButton, grade: "async" },
            motions: [
              motion({
                element: partsOf("incoming", "g", ["card", "incoming"]),
                kind: "css-animation",
                animation: "search-bar-module__BvPSCq__deckIn",
                start: 3038,
                end: 3838,
                duration: 400,
                iterations: 2,
              }),
            ],
          },
        ],
      },
    });

    expect(text).toContain("3038–3838ms g.card: opacity 0 → 1 (deckIn 400ms ×2 ease-out)");
  });
});

// ---- the speeds a take was recorded at (#270) ----

describe("the speeds a take was recorded at", () => {
  const header = (speeds: number[] | undefined, speed = 1) =>
    formatExport({
      frame: frame({
        recording: { time: 0, duration: 900 },
        performance: {
          tier: "LoAF",
          speed,
          speeds,
          live: false,
          refreshHz: 60,
          longFrames: [],
          dropped: [],
          maxFrameGap: 16,
        },
      }),
      detail: "moderate",
      annotations: [],
    }).match(/^## Performance \(.*\)$/m)?.[0];

  it("names the one speed", () => {
    expect(header([0.25], 0.25)).toBe(
      "## Performance (LoAF tier, recorded at 0.25×, display 60Hz)",
    );
  });
  it("names every speed, in the order the take used them", () => {
    expect(header([1, 0.1])).toBe(
      "## Performance (LoAF tier, recorded at 1× and 0.1×, display 60Hz)",
    );
    expect(header([1, 0.1, 2])).toBe(
      "## Performance (LoAF tier, recorded at 1×, 0.1× and 2×, display 60Hz)",
    );
  });
  it("falls back to the speed at the end for a take with no list", () => {
    expect(header(undefined, 0.5)).toBe(
      "## Performance (LoAF tier, recorded at 0.5×, display 60Hz)",
    );
  });
  it("a live frame still says live at its speed", () => {
    const text = formatExport({
      frame: frame({
        performance: {
          tier: "LoAF",
          speed: 0.5,
          live: true,
          refreshHz: 60,
          longFrames: [],
          dropped: null,
          maxFrameGap: null,
        },
      }),
      detail: "moderate",
      annotations: [],
    });
    expect(text).toContain("## Performance (LoAF tier, live at 0.5×, display 60Hz)");
  });
});
