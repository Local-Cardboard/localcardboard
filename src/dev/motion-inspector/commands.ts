// Remote control of the shared engine: one command set, called as
// engine.command(name, args), with plain JSON results. Browser scripts call it
// through page.evaluate; the MCP bridge isn't ported to Next yet (README.md).

import { SPEEDS, type Engine, type EngineSnapshot } from "./engine";
import { realTime } from "./realtime";
import { wantsMotionInspector } from "./wants";
import { AMBIENT_FILTERS, DETAIL_LEVELS, type AmbientFilter, type DetailLevel } from "./types";

/** What `state` returns: the engine state, trimmed to what a client can act on. */
export interface RemoteState {
  url: string;
  title: string;
  mode: EngineSnapshot["mode"];
  speed: number;
  frozen: boolean;
  detail: DetailLevel;
  filter: AmbientFilter;
  inspect: boolean;
  scopeCount: number;
  replay: {
    time: number;
    duration: number;
    inPoint: number;
    outPoint: number;
    playing: boolean;
    markers: number[];
    pins: { id: string; time: number; comment: string }[];
    scoped: number;
    truncated: boolean;
  } | null;
  video: {
    status: NonNullable<EngineSnapshot["video"]>["status"];
    showing: "video" | "page";
  } | null;
  annotations: number;
}

export interface CommandArgs {
  state: Record<string, never>;
  setSpeed: { speed: number };
  freeze: { frozen?: boolean };
  step: { frames?: number };
  startRecording: { scope?: string[] };
  stopRecording: Record<string, never>;
  seek: { ms: number };
  play: Record<string, never>;
  pause: Record<string, never>;
  trim: { in?: number; out?: number };
  exitReplay: Record<string, never>;
  export: { detail?: DetailLevel; filter?: AmbientFilter };
  inspect: { selector: string };
  annotations: Record<string, never>;
  pageLoadTake: Record<string, never>;
  videoTake: Record<string, never>;
}
export type CommandName = keyof CommandArgs;

class CommandError extends Error {
  name = "CommandError";
}

function num(v: unknown, name: string): number {
  if (typeof v !== "number" || !Number.isFinite(v))
    throw new CommandError(`${name} must be a number`);
  return v;
}

function query(selector: string): Element {
  let el: Element | null;
  try {
    el = document.querySelector(selector);
  } catch {
    throw new CommandError(`invalid selector: ${selector}`);
  }
  if (!el) throw new CommandError(`no element matches ${selector}`);
  return el;
}

/** A `scope` argument: a list of selectors that each match, or none given (null). */
function scopeElements(scope: unknown): Element[] | null {
  if (scope === undefined || scope === null) return null;
  if (!Array.isArray(scope) || scope.some((sel) => typeof sel !== "string"))
    throw new CommandError("scope must be a list of selectors");
  return scope.map((sel) => query(sel));
}

function remoteState(engine: Engine): RemoteState {
  const s = engine.getState();
  return {
    url: location.href,
    title: document.title,
    mode: s.mode,
    speed: s.speed,
    frozen: s.frozen,
    detail: s.detail,
    filter: s.filter,
    inspect: s.inspect,
    scopeCount: s.scopeCount,
    replay: s.replay
      ? {
          time: Math.round(s.replay.time * 10) / 10,
          duration: Math.round(s.replay.duration * 10) / 10,
          inPoint: Math.round(s.replay.inPoint),
          outPoint: Math.round(s.replay.outPoint),
          playing: s.replay.playing,
          markers: s.replay.markers.map((m) => Math.round(m)),
          pins: s.replay.pins,
          scoped: s.replay.scoped,
          truncated: s.replay.truncated,
        }
      : null,
    video: s.video ? { status: s.video.status, showing: s.video.visible ? "video" : "page" } : null,
    annotations: engine.annotations().length,
  };
}

/** Wait in real time (the page's own clock may be frozen or slowed). */
function settle(ms: number): Promise<void> {
  return new Promise((r) => realTime.setTimeout(r, ms));
}

export async function runCommand(
  engine: Engine,
  name: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  const s = engine.getState();
  switch (name as CommandName) {
    case "state":
      return remoteState(engine);

    case "setSpeed": {
      const speed = num(args.speed, "speed");
      if (!(SPEEDS as readonly number[]).includes(speed))
        throw new CommandError(`speed must be one of ${SPEEDS.join(", ")}`);
      engine.setSpeed(speed);
      return remoteState(engine);
    }

    case "freeze": {
      const want = args.frozen === undefined ? true : !!args.frozen;
      if (s.mode === "replay")
        throw new CommandError("the timeline is always still; use play/pause, or exitReplay first");
      if (want) engine.freeze();
      else engine.unfreeze();
      return remoteState(engine);
    }

    case "step": {
      const frames = args.frames === undefined ? 1 : Math.trunc(num(args.frames, "frames"));
      if (s.mode !== "replay" && !s.frozen)
        throw new CommandError("step works on the timeline or while frozen");
      if (s.mode !== "replay" && frames < 0)
        throw new CommandError("a frozen live page only steps forward");
      for (let i = 0; i < Math.abs(frames); i++) engine.stepFrame(frames < 0 ? -1 : 1);
      return remoteState(engine);
    }

    case "startRecording": {
      if (s.mode === "recording") throw new CommandError("already recording");
      // Every argument is checked before the take on the timeline is left, against the
      // page the next take records: leaving restores the take's end, so the playhead
      // goes there first (an element shown only at the playhead would be gone by then).
      let scope: Element[] | null;
      if (s.mode === "replay" && s.replay && args.scope != null) {
        const { time, playing } = s.replay;
        engine.stopPlaying();
        engine.seek(s.replay.duration);
        try {
          scope = scopeElements(args.scope);
        } catch (err) {
          // A command that fails changes nothing: the playhead, and playback, go back.
          engine.seek(time);
          if (playing) engine.play();
          throw err;
        }
      } else scope = scopeElements(args.scope);
      if (s.mode === "replay") engine.exitReplay();
      if (scope) engine.setScope(scope);
      engine.startRecording();
      return remoteState(engine);
    }

    case "stopRecording":
      if (s.mode !== "recording") throw new CommandError("not recording");
      engine.stopRecording();
      return remoteState(engine);

    case "seek": {
      if (s.mode !== "replay") throw new CommandError("no take on the timeline; record one first");
      const ms = num(args.ms, "ms");
      engine.stopPlaying();
      engine.seek(ms);
      return remoteState(engine);
    }

    case "play":
      if (s.mode !== "replay") throw new CommandError("no take on the timeline");
      engine.play();
      return remoteState(engine);

    case "pause":
      engine.stopPlaying();
      return remoteState(engine);

    case "trim": {
      const rs = s.replay;
      if (!rs) throw new CommandError("no take on the timeline");
      engine.setTrim(
        args.in === undefined ? rs.inPoint : num(args.in, "in"),
        args.out === undefined ? rs.outPoint : num(args.out, "out"),
      );
      return remoteState(engine);
    }

    case "exitReplay":
      engine.exitReplay();
      return remoteState(engine);

    case "export": {
      const detail = (args.detail ?? s.detail) as DetailLevel;
      const filter = (args.filter ?? s.filter) as AmbientFilter;
      if (!DETAIL_LEVELS.includes(detail))
        throw new CommandError(`detail must be one of ${DETAIL_LEVELS.join(", ")}`);
      if (!AMBIENT_FILTERS.includes(filter))
        throw new CommandError(`filter must be one of ${AMBIENT_FILTERS.join(", ")}`);
      return engine.buildExport(engine.annotations(), detail, filter);
    }

    case "inspect": {
      const el = query(String(args.selector ?? ""));
      const r = el.getBoundingClientRect();
      return engine.inspect(el, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
    }

    case "annotations":
      return engine.annotations().map((a, i) => {
        const c = engine.captures.get(a.id);
        return {
          number: i + 1,
          id: a.id,
          comment: a.comment,
          element: c?.target?.label ?? c?.element ?? null,
          at: c?.snapshot.recording ? Math.round(c.snapshot.recording.time) : null,
        };
      });

    case "pageLoadTake":
      // Reloads the page; the take shows up on the timeline once it loads. A page the
      // clock wasn't patched for (after a router move to one) isn't reloaded.
      if (!wantsMotionInspector(location)) return { reloading: false };
      void settle(50).then(() => engine.startPageLoadTake());
      return { reloading: true };

    case "videoTake":
      // The browser only allows tab capture from a user gesture (a key or click on the page).
      if (!engine.videoSupported)
        throw new CommandError(
          "video takes need tab capture (desktop Chromium); not available in this browser",
        );
      throw new CommandError(
        "video takes need a user gesture: press ⇧V on the page (or ⋯ → Video take); from Playwright, use videoTake(), which presses ⇧V",
      );

    default:
      throw new CommandError(`unknown command: ${name}`);
  }
}
