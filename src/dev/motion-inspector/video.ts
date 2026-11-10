// Video takes (⇧V): record the tab itself, for what the DOM recorder can't
// replay (canvas, WebGL, video). The DOM recorder runs underneath as usual, so
// markers, export, pins and inspect keep working; the timeline shows the video
// on top of the replayed page and seeks it with the playhead.

import { realTime } from "./realtime";

export interface VideoClip {
  url: string;
  mimeType: string;
  /** Real time (performance.now) of the clip's first frame. */
  realStart: number;
}

// MP4 seeks more precisely than MediaRecorder's WebM (which has no cues), so prefer it.
const MIME_TYPES = [
  "video/mp4;codecs=avc1",
  "video/mp4",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
];

/** Tab capture and recording are available (Chromium on desktop; not iOS Safari). */
export function videoTakesSupported(): boolean {
  return (
    typeof MediaRecorder !== "undefined" &&
    typeof navigator.mediaDevices?.getDisplayMedia === "function"
  );
}

function pickMimeType(): string {
  return MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
}

export class VideoCapture {
  private chunks: Blob[] = [];
  private stopped: Promise<VideoClip | null> | null = null;
  /** Real time the recorder started (its first frame). */
  realStart = 0;
  /** The user stopped sharing from the browser's own UI. */
  onEnded: (() => void) | null = null;

  private constructor(
    private stream: MediaStream,
    private recorder: MediaRecorder,
  ) {}

  /**
   * Ask for this tab (Chromium offers it first with preferCurrentTab) and start
   * recording. Must run inside a user gesture. Rejects if the user cancels.
   */
  static async start(): Promise<VideoCapture> {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: "browser", frameRate: { ideal: 60 } },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: "include",
      surfaceSwitching: "exclude",
    } as DisplayMediaStreamOptions);
    try {
      return await VideoCapture.record(stream);
    } catch (err) {
      // The tab is shared by now: a recorder that can't start must not leave it so.
      for (const t of stream.getTracks()) t.stop();
      throw err;
    }
  }

  private static async record(stream: MediaStream): Promise<VideoCapture> {
    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(stream, {
      mimeType: mimeType || undefined,
      videoBitsPerSecond: 12_000_000,
    });
    const capture = new VideoCapture(stream, recorder);
    recorder.ondataavailable = (e) => {
      if (e.data.size) capture.chunks.push(e.data);
    };
    for (const track of stream.getVideoTracks())
      track.addEventListener("ended", () => capture.onEnded?.());
    await new Promise<void>((resolve, reject) => {
      recorder.onstart = () => {
        capture.realStart = realTime.now();
        resolve();
      };
      recorder.onerror = () => reject(new Error("MediaRecorder failed to start"));
      recorder.start();
    });
    return capture;
  }

  /** Stop recording and sharing; resolves with the clip (null if nothing was recorded). */
  stop(): Promise<VideoClip | null> {
    if (this.stopped) return this.stopped;
    this.stopped = new Promise((resolve) => {
      const finish = () => {
        for (const t of this.stream.getTracks()) t.stop();
        if (!this.chunks.length) return resolve(null);
        const type = this.recorder.mimeType || this.chunks[0]!.type || "video/webm";
        const blob = new Blob(this.chunks, { type });
        resolve({ url: URL.createObjectURL(blob), mimeType: type, realStart: this.realStart });
      };
      if (this.recorder.state === "inactive") finish();
      else {
        this.recorder.onstop = finish;
        this.recorder.stop();
      }
    });
    return this.stopped;
  }
}
