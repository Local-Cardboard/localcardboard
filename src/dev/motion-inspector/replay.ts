// Scrubbing a take on the real DOM.
//
// Entering replay stops the page's own CSS transitions and animations (a
// stylesheet) and parks its script animations, so nothing but the recording
// decides what's on screen. Seeking undoes/redoes recorded DOM changes up to
// the playhead and shows every recorded animation at its exact time with a
// paused "ghost" Web Animation. Exiting redoes everything to the end state the
// app left, so React and the app find the DOM as they left it.

import { animationTarget, isToolUI } from "./dom";
import { createGhost, isGhost } from "./ghosts";
import { currentTimeAt, shownAt, type AnimRecord, type Op, type Take } from "./recorder";

const FREEZE_CSS =
  "*, *::before, *::after { transition: none !important; animation: none !important; }";

function flushStyles(): void {
  // Forces style and layout, so the next change is a separate style change.
  void document.documentElement.offsetHeight;
  void getComputedStyle(document.documentElement).opacity;
}

function insertionRef(parent: Node, prev: Node | null, next: Node | null): Node | null {
  if (next && next.parentNode === parent) return next;
  if (prev && prev.parentNode === parent) return prev.nextSibling;
  return prev ? null : parent.firstChild;
}

function setAttr(el: Element, name: string, ns: string | null, value: string | null): void {
  if (value === null) {
    if (ns)
      el.removeAttributeNS(ns, name); // MutationRecord names are local names
    else el.removeAttribute(name);
  } else if (ns) el.setAttributeNS(ns, name, value);
  else el.setAttribute(name, value);
}

function undo(op: Op): void {
  switch (op.type) {
    case "child": {
      for (const n of op.added) if (n.parentNode === op.parent) op.parent.removeChild(n);
      const ref = insertionRef(op.parent, op.prev, op.next);
      for (const n of op.removed) op.parent.insertBefore(n, ref);
      break;
    }
    case "attr":
      setAttr(op.el, op.name, op.ns, op.old);
      break;
    case "text":
      op.node.data = op.old;
      break;
    case "value":
      if (op.prop === "checked") (op.el as HTMLInputElement).checked = op.old as boolean;
      else op.el.value = op.old as string;
      break;
  }
}

function redo(op: Op): void {
  switch (op.type) {
    case "child": {
      for (const n of op.removed) if (n.parentNode === op.parent) op.parent.removeChild(n);
      const ref = insertionRef(op.parent, op.prev, op.next);
      for (const n of op.added) op.parent.insertBefore(n, ref);
      break;
    }
    case "attr":
      setAttr(op.el, op.name, op.ns, op.next);
      break;
    case "text":
      op.node.data = op.next;
      break;
    case "value":
      if (op.prop === "checked") (op.el as HTMLInputElement).checked = op.next as boolean;
      else op.el.value = op.next as string;
      break;
  }
}

type CssAnimationRef = { target: Element; name: string; pseudo: string | null };

/**
 * The page's CSS animations that have finished. Those with a forward fill are
 * still in `getAnimations()`; one without leaves the list when it ends, so it
 * is found as an element that renders with an `animation-name` and has no
 * unfinished animation of that name.
 */
function finishedCssAnimations(): CssAnimationRef[] {
  const out: CssAnimationRef[] = [];
  const unfinished = new Map<Element, Set<string>>();
  const id = (name: string, pseudo: string | null) => `${name}|${pseudo}`;
  for (const anim of document.getAnimations()) {
    if (!(anim instanceof CSSAnimation) || isGhost(anim)) continue;
    const target = animationTarget(anim);
    if (!target || isToolUI(target)) continue;
    const pseudo = (anim.effect as KeyframeEffect | null)?.pseudoElement ?? null;
    if (anim.playState === "finished") {
      out.push({ target, name: anim.animationName, pseudo });
      continue;
    }
    const names = unfinished.get(target) ?? new Set<string>();
    names.add(id(anim.animationName, pseudo));
    unfinished.set(target, names);
  }
  for (const el of document.querySelectorAll("*")) {
    if (isToolUI(el) || el.getClientRects().length === 0) continue;
    for (const pseudo of [null, "::before", "::after"] as const) {
      const style = getComputedStyle(el, pseudo);
      if (style.animationName === "none") continue;
      if (pseudo && (style.content === "none" || style.content === "normal")) continue;
      for (const name of style.animationName.split(",").map((n) => n.trim())) {
        if (name === "none" || unfinished.get(el)?.has(id(name, pseudo))) continue;
        if (!out.some((f) => f.target === el && f.name === name && f.pseudo === pseudo))
          out.push({ target: el, name, pseudo });
      }
    }
  }
  return out;
}

export interface GhostEntry {
  rec: AnimRecord;
  ghost: Animation;
}

export class Replay {
  /** Number of ops currently applied (all of them = the app's end state). */
  private cursor: number;
  private ghosts: GhostEntry[] = [];
  private ghostKey = "";
  private parked: { anim: Animation; effect: AnimationEffect | null }[] = [];
  private sheet: HTMLStyleElement | null = null;
  /** CSS animations that had finished before the freeze sheet went on; they restart when it comes off. */
  private finishedBefore: CssAnimationRef[] = [];
  private failures = 0;
  time = 0;

  constructor(readonly take: Take) {
    this.cursor = take.ops.length;
  }

  enter(): void {
    try {
      this.finishedBefore = finishedCssAnimations();
    } catch (err) {
      // Without the list, intros restart on exit, as they did before; the take still opens.
      console.warn("[motion-inspector] couldn't note the page's finished animations", err);
    }
    this.sheet = document.createElement("style");
    this.sheet.setAttribute("data-motion-inspector-replay", "");
    this.sheet.textContent = FREEZE_CSS;
    document.head.appendChild(this.sheet);
    flushStyles();
    for (const anim of document.getAnimations()) {
      if (isGhost(anim)) continue;
      const t = animationTarget(anim);
      if (!t || isToolUI(t)) continue;
      if (anim instanceof CSSTransition || anim instanceof CSSAnimation) continue; // the sheet cancels them
      this.parked.push({ anim, effect: anim.effect });
      anim.effect = null;
    }
  }

  seek(t: number): void {
    this.time = Math.min(Math.max(t, 0), this.take.duration);
    this.applyOps(this.time);
    this.syncGhosts(this.time);
  }

  private applyOps(t: number): void {
    const ops = this.take.ops;
    // Ops at exactly t are applied: the frame at t shows what happened at t.
    let target = this.cursor;
    while (target > 0 && ops[target - 1]!.t > t) target--;
    while (target < ops.length && ops[target]!.t <= t) target++;
    while (this.cursor > target) this.safely(undo, ops[--this.cursor]!);
    while (this.cursor < target) this.safely(redo, ops[this.cursor++]!);
  }

  private safely(fn: (op: Op) => void, op: Op): void {
    try {
      fn(op);
    } catch (err) {
      // The app changed the DOM while we were scrubbing (inspect mode); skip what no longer fits.
      if (this.failures++ < 5) console.warn("[motion-inspector] replay step skipped", err);
    }
  }

  private syncGhosts(t: number): void {
    const want = shownAt(this.take, t);
    const key = want.map(({ rec, held }) => `${rec.seq}${held ? "h" : ""}`).join(",");
    if (key !== this.ghostKey) {
      // Rebuild in composite order so later animations still win, as they did live.
      this.cancelGhosts();
      for (const { rec, held } of want) {
        try {
          const ghost = createGhost(rec.target, rec.keyframes, {
            ...rec.timing,
            // A transition fills backwards only; holding its end value takes both.
            ...(held ? { fill: "both" as const } : {}),
            ...(rec.pseudo ? { pseudoElement: rec.pseudo } : {}),
          });
          this.ghosts.push({ rec, ghost });
        } catch (err) {
          if (this.failures++ < 5)
            console.warn("[motion-inspector] couldn't replay an animation", rec.name, err);
        }
      }
      this.ghostKey = key;
    }
    for (const { rec, ghost } of this.ghosts) {
      const ct = currentTimeAt(rec, t);
      if (ct === null) continue;
      ghost.currentTime = ct;
    }
  }

  private cancelGhosts(): void {
    for (const { ghost } of this.ghosts) ghost.cancel();
    this.ghosts = [];
    this.ghostKey = "";
  }

  /** Ghosts showing the current frame, with the recording they replay. */
  currentGhosts(): readonly GhostEntry[] {
    return this.ghosts;
  }

  /**
   * Removing the freeze sheet restarts the page's CSS animations from 0, which
   * would replay intros. Put each back where the take left it: finished ones
   * finish (those that finished before the take too), loops continue from their
   * recorded time, and one the page had paused stays paused there.
   */
  private resumeCssAnimations(): void {
    const end = this.take.duration;
    for (const anim of document.getAnimations()) {
      if (!(anim instanceof CSSAnimation) || isGhost(anim)) continue;
      const target = animationTarget(anim);
      if (!target || isToolUI(target)) continue;
      const rec = this.take.anims
        .filter(
          (r) =>
            r.kind === "css-animation" &&
            r.target === target &&
            r.name === anim.animationName &&
            r.pseudo === ((anim.effect as KeyframeEffect | null)?.pseudoElement ?? null),
        )
        .pop();
      if (!rec) {
        // Not in the take: if it had finished before the take, it finishes again.
        const pseudo = (anim.effect as KeyframeEffect | null)?.pseudoElement ?? null;
        const was = this.finishedBefore.some(
          (f) => f.target === target && f.name === anim.animationName && f.pseudo === pseudo,
        );
        if (was) {
          try {
            anim.finish();
          } catch {
            // leave it running from the start
          }
        }
        continue;
      }
      try {
        if (rec.finishedAt !== null && rec.endedAt === null) anim.finish();
        else {
          const ct = currentTimeAt(rec, end);
          if (ct !== null) anim.currentTime = ct;
          // The page had paused it with pause(): the new one stays paused.
          if (rec.pausedByPage) anim.pause();
        }
      } catch {
        // leave it running from the start
      }
    }
  }

  exit(): void {
    this.cancelGhosts();
    const ops = this.take.ops;
    while (this.cursor < ops.length) this.safely(redo, ops[this.cursor++]!);
    // Let the end state settle with transitions still off, so removing the
    // sheet doesn't transition from the scrubbed frame to the end state.
    flushStyles();
    this.sheet?.remove();
    this.sheet = null;
    flushStyles();
    this.resumeCssAnimations();
    this.finishedBefore = [];
    for (const { anim, effect } of this.parked) {
      try {
        anim.effect = effect;
      } catch {
        // the animation went away
      }
    }
    this.parked = [];
  }
}
