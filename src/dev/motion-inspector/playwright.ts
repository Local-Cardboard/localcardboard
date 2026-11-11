// Playwright adapter: drive the page's shared engine from a test or script.
// The command set in commands.ts, run through page.evaluate. Used by
// `npm run motion:check` (src/tools/motion-inspector-check.mjs).
//
//   import { motionInspector } from "../dev/motion-inspector/playwright.ts"; // from src/tools, run with tsx
//   const mi = motionInspector(page);
//   await mi.ready();
//   await mi.setSpeed(0.25);
//   await mi.record(() => page.click(".account-trigger"));
//   await mi.seek(300);
//   console.log(await mi.export({ detail: "detailed" }));
//   await mi.videoTake(() => page.click("canvas"));   // needs the launch flags below
//
// Node-side only.
// Waits poll from Node: on a frozen page (or one on the timeline) the page's own
// requestAnimationFrame and setTimeout are frozen too, and Playwright's
// waitForFunction polls with those.

import type { Page } from "playwright-core";
import type { CommandArgs, CommandName, RemoteState } from "./commands";
import type { InspectInfo } from "./engine";
import type { AmbientFilter, DetailLevel } from "./types";

export interface MotionInspector {
  /** Wait until the page's engine is installed (after goto/reload). */
  ready(timeoutMs?: number): Promise<void>;
  call<N extends CommandName>(name: N, args?: CommandArgs[N]): Promise<unknown>;
  state(): Promise<RemoteState>;
  setSpeed(speed: 1 | 0.5 | 0.25 | 0.1 | 2): Promise<RemoteState>;
  freeze(): Promise<RemoteState>;
  unfreeze(): Promise<RemoteState>;
  /** Frozen: advance the live page n 60Hz frames. Timeline: n recorded frames (negative goes back). */
  step(frames?: number): Promise<RemoteState>;
  startRecording(opts?: { scope?: string[] }): Promise<RemoteState>;
  stopRecording(): Promise<RemoteState>;
  /** Record around an interaction: start, run it, wait `settleMs` for the animations, stop. */
  record(
    interaction: () => Promise<unknown>,
    opts?: { scope?: string[]; settleMs?: number },
  ): Promise<RemoteState>;
  seek(ms: number): Promise<RemoteState>;
  play(): Promise<RemoteState>;
  pause(): Promise<RemoteState>;
  trim(range: { in?: number; out?: number }): Promise<RemoteState>;
  exitReplay(): Promise<RemoteState>;
  /** The Lapse-format markdown for the current frame (live or at the playhead). */
  export(opts?: { detail?: DetailLevel; filter?: AmbientFilter }): Promise<string>;
  inspect(selector: string): Promise<InspectInfo>;
  annotations(): Promise<
    { number: number; id: string; comment: string; element: string | null; at: number | null }[]
  >;
  /**
   * Record a video take around an interaction. The browser only allows tab capture
   * from a user gesture, so this presses ⇧V (a real key press). Launch Chromium with
   * `--auto-accept-this-tab-capture` so the "share this tab" prompt is accepted.
   * Resolves once the clip is ready on the timeline.
   */
  videoTake(
    interaction: () => Promise<unknown>,
    opts?: { settleMs?: number; timeoutMs?: number },
  ): Promise<RemoteState>;
  /** Reload with recording live from document_start, let the intro play for `settleMs`, then stop onto the timeline. */
  pageLoadTake(opts?: { settleMs?: number; timeoutMs?: number }): Promise<RemoteState>;
}

/** Poll `check` in the page from Node until it's true. */
async function until(
  page: Page,
  check: () => boolean,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await page.evaluate(check).catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
    await page.waitForTimeout(50);
  }
}

export function motionInspector(page: Page): MotionInspector {
  const call = <N extends CommandName>(name: N, args?: CommandArgs[N]): Promise<unknown> =>
    page
      .evaluate(
        ([n, a]) => {
          const engine = (
            window as unknown as {
              __motionInspector?: { command(n: string, a: unknown): Promise<unknown> };
            }
          ).__motionInspector;
          if (!engine) throw new Error("motion inspector isn't installed on this page");
          return engine.command(n, a ?? {});
        },
        [name, args ?? null] as const,
      )
      .catch((e: Error) => {
        // "page.evaluate: Error: no take…" → "no take…"
        throw new Error(`${name}: ${e.message.replace(/^page\.evaluate: (\w*Error: )?/, "")}`);
      });
  const st = <N extends CommandName>(name: N, args?: CommandArgs[N]) =>
    call(name, args) as Promise<RemoteState>;

  const ready = (timeoutMs = 10_000) =>
    until(
      page,
      () => !!(window as unknown as { __motionInspector?: unknown }).__motionInspector,
      timeoutMs,
      "the motion inspector",
    );

  return {
    ready,
    call,
    state: () => st("state"),
    setSpeed: (speed) => st("setSpeed", { speed }),
    freeze: () => st("freeze", { frozen: true }),
    unfreeze: () => st("freeze", { frozen: false }),
    step: (frames = 1) => st("step", { frames }),
    startRecording: (opts = {}) => st("startRecording", opts),
    stopRecording: () => st("stopRecording"),
    async record(interaction, opts = {}) {
      await st("startRecording", { scope: opts.scope });
      try {
        await interaction();
        await page.waitForTimeout(opts.settleMs ?? 800);
      } finally {
        // Stop even if the interaction threw, so the page isn't left recording.
        await st("stopRecording").catch(() => undefined);
      }
      return st("state");
    },
    seek: (ms) => st("seek", { ms }),
    play: () => st("play"),
    pause: () => st("pause"),
    trim: (range) => st("trim", range),
    exitReplay: () => st("exitReplay"),
    export: (opts = {}) => call("export", opts) as Promise<string>,
    inspect: (selector) => call("inspect", { selector }) as Promise<InspectInfo>,
    annotations: () => call("annotations") as ReturnType<MotionInspector["annotations"]>,
    async videoTake(interaction, { settleMs = 800, timeoutMs = 10_000 } = {}) {
      type W = { __motionInspector: { getState(): { video: { status: string } | null } } };
      // Page-side functions are serialized by Playwright, so each one is self-contained.
      const status = () =>
        (window as unknown as W).__motionInspector.getState().video?.status ?? null;
      // Our shortcuts ignore keys typed into a field: take focus out of any first.
      await page.evaluate(() => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        (a as HTMLElement | null)?.blur?.();
      });
      await page.keyboard.press("Shift+KeyV");
      await until(
        page,
        () => (window as unknown as W).__motionInspector.getState().video?.status === "recording",
        timeoutMs,
        "the video take to start (is --auto-accept-this-tab-capture set?)",
      );
      try {
        await interaction();
        await page.waitForTimeout(settleMs);
      } finally {
        // Stopped through the engine: only starting needs a real key press (the tab
        // capture's user gesture), and the interaction may have left a field focused,
        // where ⇧V is text. Blurring it instead would record a blur it never made.
        if ((await page.evaluate(status)) === "recording")
          await page.evaluate(() =>
            (
              window as unknown as { __motionInspector: { videoShortcut(): void } }
            ).__motionInspector.videoShortcut(),
          );
      }
      await until(
        page,
        () => (window as unknown as W).__motionInspector.getState().video?.status === "ready",
        timeoutMs,
        "the video clip",
      );
      return st("state");
    },
    async pageLoadTake({ settleMs = 1500, timeoutMs = 15_000 } = {}) {
      const nav = page.waitForEvent("load", { timeout: timeoutMs });
      await call("pageLoadTake");
      await nav;
      await ready(timeoutMs);
      // Like ⇧L: the take records from document_start until it's stopped.
      await until(
        page,
        () =>
          (
            window as unknown as { __motionInspector: { getState(): { mode: string } } }
          ).__motionInspector.getState().mode === "recording",
        timeoutMs,
        "the page-load take",
      );
      await page.waitForTimeout(settleMs);
      return st("stopRecording");
    },
  };
}
