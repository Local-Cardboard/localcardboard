// Ways real people type, played into the bar for watching the search icon
// (Emil's break-ui, Nov 13, 2026: the worst case for an animated icon is the
// typing, not the text). Each letter goes in as the field's own input event,
// so the bar sees exactly what a keyboard would give it.

type Step =
  | { type: string; every: number }
  | { del: number; every: number }
  | { paste: string }
  | { wait: number }
  | { enter: true }
  | { away: true };

export const TYPING: { label: string; steps: Step[] }[] = [
  { label: "One letter", steps: [{ type: "s", every: 0 }] },
  { label: "Fast word", steps: [{ type: "lightning bolt", every: 70 }] },
  { label: "Steady", steps: [{ type: "sol ring", every: 250 }] },
  // Just slower than the bar's 300ms for "still typing": the cards stop between letters.
  { label: "Hesitant", steps: [{ type: "bolt", every: 330 }] },
  {
    label: "Letter, then delete",
    steps: [{ type: "s", every: 0 }, { wait: 150 }, { del: 1, every: 0 }],
  },
  {
    label: "Hold backspace",
    steps: [{ type: "lightning", every: 60 }, { wait: 1000 }, { del: 9, every: 35 }],
  },
  { label: "Paste", steps: [{ paste: "Garruk, Veiled Butcher" }] },
  {
    label: "Enter mid-shuffle",
    steps: [{ type: "bolt", every: 80 }, { wait: 100 }, { enter: true }],
  },
  {
    label: "Tap away mid-shuffle",
    steps: [{ type: "bo", every: 80 }, { wait: 100 }, { away: true }],
  },
];

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Sets the field's value as typing would: React hears it as an ordinary change. */
function put(input: HTMLInputElement, value: string, inputType = "insertText") {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set?.call(input, value);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
}

/** Plays `steps` into the field from an empty bar. Stops early when `still()` turns false. */
export async function play(input: HTMLInputElement, steps: Step[], still: () => boolean) {
  input.focus();
  put(input, "", "deleteContent");
  await sleep(500);
  for (const step of steps) {
    if (!still()) return;
    if ("type" in step) {
      for (const letter of step.type) {
        if (!still()) return;
        put(input, input.value + letter);
        await sleep(step.every);
      }
    } else if ("del" in step) {
      for (let i = 0; i < step.del; i++) {
        if (!still()) return;
        put(input, input.value.slice(0, -1), "deleteContentBackward");
        await sleep(step.every);
      }
    } else if ("paste" in step) put(input, step.paste, "insertFromPaste");
    else if ("wait" in step) await sleep(step.wait);
    else if ("enter" in step) input.form?.requestSubmit();
    else input.blur();
  }
}
