// Build a FrameSnapshot: every relevant animation at this moment, grouped by element.

import { animationConfig, describeAnimation, describeJsMotion, transitionConfig } from "./describe";
import { animationTarget, isToolUI, labelParts, shortSelector, tagWithClass } from "./dom";
import { isGhost } from "./ghosts";
import { labelOf } from "./names";
import { rawPlaybackRate } from "./patches";
import type { Registry } from "./registry";
import {
  findTriggers,
  START_SLACK_MS,
  type StartedAnimation,
  type TriggerLogData,
} from "./triggers";
import type { AnimInfo, ElementSnap, FrameSnapshot, InteractionState, Relation } from "./types";

export interface CaptureContext {
  registry: Registry;
  now(): number; // virtual
  speed: number;
  frozen: boolean;
  interaction: InteractionState;
}

export interface CaptureTarget {
  element: Element | null;
  /** Viewport point of the click, to catch animating elements that can't be hit-tested. */
  point: { x: number; y: number } | null;
}

/** Finished animations stay in a frame this long (virtual ms), shown "@ done". */
const RECENT_DONE_MS = 1000;
const RELATION_ORDER: Relation[] = ["self", "under-point", "ancestor", "child", "page"];

interface Group {
  el: Element;
  relation: Relation;
  anims: AnimInfo[];
}

/** Page animations right now, excluding Agentation, our panel and replay ghosts. */
export function pageAnimations(): Animation[] {
  return document.getAnimations().filter((a) => {
    if (isGhost(a)) return false;
    const t = animationTarget(a);
    return t !== null && !isToolUI(t);
  });
}

function isLargeElement(el: Element): boolean {
  if (el === document.body || el === document.documentElement) return true;
  const r = el.getBoundingClientRect();
  return r.width * r.height > 0.25 * window.innerWidth * window.innerHeight;
}

function rectContains(el: Element, p: { x: number; y: number }): boolean {
  const r = el.getBoundingClientRect();
  return (
    r.width > 0 &&
    r.height > 0 &&
    p.x >= r.left &&
    p.x <= r.right &&
    p.y >= r.top &&
    p.y <= r.bottom
  );
}

export function snapElement(el: Element, relation: Relation, anims: AnimInfo[]): ElementSnap {
  const r = el.getBoundingClientRect();
  const parts = labelParts(el);
  return {
    label: labelOf(parts),
    parts,
    tagClass: tagWithClass(el),
    selector: shortSelector(el),
    relation,
    rect: { x: r.left, y: r.top, width: r.width, height: r.height },
    anims,
    transitionConfig: transitionConfig(el),
    animationConfig: animationConfig(el),
  };
}

/**
 * A finished animation is stale when a later one on the same element animates
 * the same property (e.g. the menu's open transitions, once it starts closing).
 */
function dropSuperseded(anims: AnimInfo[]): AnimInfo[] {
  return anims.filter((a) => {
    if (a.phase !== "done" || a.startedAt === null) return true;
    const props = new Set(a.properties.map((p) => p.property));
    return !anims.some(
      (b) =>
        b !== a &&
        b.startedAt !== null &&
        b.startedAt > a.startedAt! &&
        b.properties.some((p) => props.has(p.property)),
    );
  });
}

export interface FrameItem {
  anim: Animation;
  info: AnimInfo;
}

export interface JsMotion {
  el: Element;
  props: { property: string; startedAt: number }[];
}

/** Classify animations against the target, group them by element, and build the snapshot. */
function assembleFrame(
  ctx: CaptureContext,
  target: CaptureTarget,
  items: FrameItem[],
  js: JsMotion[],
  frameTime: (involvedFinite: AnimInfo[]) => number | null,
  recording: FrameSnapshot["recording"],
  /** The trigger log and the time in it that prints as 0ms (given the frame time). */
  triggers: { log: TriggerLogData; base: (frameTime: number) => number } | null,
): { snapshot: FrameSnapshot; target: ElementSnap | null } {
  const el = target.element;
  // Clicking empty space often picks a big container (#root, main). Then only
  // descendants under the click point count, not everything on the page.
  const bigTarget = el ? isLargeElement(el) : false;
  const relationOf = (t: Element, infinite: boolean): Relation | null => {
    if (!el) return infinite ? null : "page";
    if (t === el) return "self";
    if (t.contains(el)) return "ancestor";
    if (el.contains(t) && !bigTarget) return "child";
    if (target.point && rectContains(t, target.point)) return "under-point";
    return null;
  };

  const involved = new Map<Element, Group>();
  const ambient = new Map<Element, Group>();
  const add = (map: Map<Element, Group>, t: Element, relation: Relation, info: AnimInfo) => {
    const g = map.get(t) ?? { el: t, relation, anims: [] };
    g.anims.push(info);
    map.set(t, g);
  };

  for (const { anim, info } of items) {
    const t = animationTarget(anim);
    if (!t || !t.isConnected) continue;
    const relation = relationOf(t, info.iterations === "infinite");
    if (relation) add(involved, t, relation, info);
    else add(ambient, t, "page", info);
  }

  for (const { el: t, props } of js) {
    if (!t.isConnected) continue;
    const relation = relationOf(t, false);
    for (const p of props) {
      const info = describeJsMotion(t, p.property, p.startedAt);
      if (relation) add(involved, t, relation, info);
      else add(ambient, t, "page", info);
    }
  }

  for (const groups of [involved, ambient])
    for (const g of groups.values()) g.anims = dropSuperseded(g.anims);

  const finite = Array.from(involved.values()).flatMap((g) =>
    g.anims.filter((a) => a.iterations !== "infinite" && a.startedAt !== null),
  );

  const order = (groups: Map<Element, Group>) =>
    Array.from(groups.values()).sort((a, b) => {
      const r = RELATION_ORDER.indexOf(a.relation) - RELATION_ORDER.indexOf(b.relation);
      if (r !== 0) return r;
      return a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });

  const ft = frameTime(finite);
  let triggerSummaries: FrameSnapshot["triggers"];
  if (triggers && ft !== null) {
    // Explain the current interaction: animations still running, plus finished
    // ones that started after them, not leftovers from an earlier interaction.
    const all: StartedAnimation[] = [];
    const runningStarts: number[] = [];
    for (const g of involved.values()) {
      for (const a of g.anims) {
        if (a.iterations === "infinite" || a.startedAt === null) continue;
        all.push({ el: g.el, name: a.name, startedAt: a.startedAt });
        if (a.phase !== "done") runningStarts.push(a.startedAt);
      }
    }
    // Finished animations that started with the running ones, give or take the slack.
    const since = runningStarts.length ? Math.min(...runningStarts) - START_SLACK_MS : -Infinity;
    const started = all.filter((a) => a.startedAt >= since);
    triggerSummaries = findTriggers(started, triggers.log, triggers.base(ft));
  }

  const elements = order(involved).map((g) => snapElement(g.el, g.relation, g.anims));
  const ambientSnaps = order(ambient).map((g) => snapElement(g.el, "page", g.anims));
  const targetSnap = el
    ? (elements.find((e) => e.relation === "self") ?? snapElement(el, "self", []))
    : null;

  return {
    snapshot: {
      virtualTime: ctx.now(),
      speed: ctx.speed,
      frozen: ctx.frozen,
      frameTime: ft,
      elements,
      ambient: ambientSnaps,
      trackedElements: ctx.registry.trackedElementCount(),
      interaction: ctx.interaction,
      recording,
      triggers: triggerSummaries,
    },
    target: targetSnap,
  };
}

/** A live frame: what the page's animations are doing right now. */
export async function captureFrame(
  ctx: CaptureContext,
  target: CaptureTarget = { element: null, point: null },
  log: TriggerLogData | null = null,
): Promise<{ snapshot: FrameSnapshot; target: ElementSnap | null }> {
  const { registry } = ctx;
  const live = pageAnimations();
  for (const a of live) registry.add(a);
  const all = new Set<Animation>(live);
  for (const entry of registry.recentlyFinished(RECENT_DONE_MS)) all.add(entry.anim);

  // A pause only takes effect on the next frame; wait so currentTime is the frozen one.
  if (ctx.frozen) await Promise.all(Array.from(all, (a) => a.ready.catch(() => undefined)));

  const nowAtStart = ctx.now();
  const items: FrameItem[] = [];
  for (const anim of all) {
    const t = animationTarget(anim);
    if (!t || !t.isConnected) continue;
    const seen = registry.add(anim);
    const info = describeAnimation(anim, {
      startedAt: seen?.startedAt ?? null,
      withKeyframesSource: true,
      rule: seen?.rule ?? null,
    });
    if (!info) continue;
    // A live animation knows exactly how far in it is; derive its start from that
    // (animation time → virtual time) and keep it for when it finishes.
    const browserRate = rawPlaybackRate(anim); // the page's rate × our speed
    if (info.currentTime !== null && info.phase !== "done" && browserRate > 0) {
      info.startedAt = nowAtStart - (info.currentTime * ctx.speed) / browserRate;
      if (seen) seen.startedAt = info.startedAt;
    }
    items.push({ anim, info });
  }

  return assembleFrame(
    ctx,
    target,
    items,
    registry.activeJsMotion(),
    (finite) => {
      // Frame origin: the earliest start among involved, finite animations that
      // are still running; only if none are, among the ones that just finished.
      const running = finite.filter((a) => a.phase !== "done");
      const origin = Math.min(
        ...(running.length ? running : finite).map((a) => a.startedAt as number),
      );
      return Number.isFinite(origin) ? Math.max(0, ctx.now() - origin) : null;
    },
    null,
    log ? { log, base: (ft) => ctx.now() - ft } : null,
  );
}

/** A recorded frame: the replay ghosts at the playhead, described as the animations they replay. */
export function captureRecordedFrame(
  ctx: CaptureContext,
  target: CaptureTarget,
  items: FrameItem[],
  js: JsMotion[],
  recording: NonNullable<FrameSnapshot["recording"]>,
): { snapshot: FrameSnapshot; target: ElementSnap | null } {
  // A take's copy carries its Sequence instead of the moment's triggers.
  return assembleFrame(ctx, target, items, js, () => recording.time, recording, null);
}
