// The particle effect from the component Ronny brought as the base (Aceternity
// UI's "Placeholders and Vanish Input"): text is drawn into a canvas, every
// inked pixel becomes a particle, and a sweep sets them loose to jitter and
// shrink away. Changed from the base: it runs on the clock, not per frame (so
// a 120Hz phone doesn't play it twice as fast), it is much quicker (the base
// takes about 1.5s; this is under half a second, because a player is typing
// under it), and the sweep can run either way.

/** The canvas holds twice as many pixels as it shows, as the base does. */
const SCALE = 2;

interface Particle {
  x: number;
  y: number;
  r: number;
}

export interface DissolveOptions {
  canvas: HTMLCanvasElement;
  text: string;
  /** The element whose font and colour the text is drawn in, and whose width it is fitted to. */
  like: HTMLElement;
  /** The width the text takes on screen, in CSS px. The canvas text is squeezed to match (the site font is set at 95% width, which a canvas can't ask for). */
  width: number;
  /** Which way the sweep runs: from the first letter on, or from the last letter back. */
  from: "start" | "end";
  onDone?: () => void;
}

/** How long the sweep takes to cross the text, and how long a loosed particle lasts. */
const SWEEP_MS = 220;
const LIFE_MS = 220;

/** Draws the text, then dissolves it. Returns a function that stops it. */
export function dissolve({ canvas, text, like, width, from, onDone }: DissolveOptions): () => void {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || text === "") {
    onDone?.();
    return () => {};
  }
  const box = canvas.getBoundingClientRect();
  canvas.width = Math.round(box.width * SCALE);
  canvas.height = Math.round(box.height * SCALE);

  const style = getComputedStyle(like);
  const size = parseFloat(style.fontSize) * SCALE;
  ctx.font = `${style.fontWeight} ${size}px ${style.fontFamily}`;
  ctx.textBaseline = "middle";
  ctx.fillStyle = style.color;
  const drawn = ctx.measureText(text).width;
  const squeeze = drawn > 0 ? (width * SCALE) / drawn : 1;
  ctx.save();
  ctx.scale(squeeze, 1);
  ctx.fillText(text, 0, canvas.height / 2);
  ctx.restore();

  // Every inked pixel is a particle, as in the base.
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let particles: Particle[] = [];
  let far = 0;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      if ((data[4 * (y * canvas.width + x) + 3] ?? 0) > 96) {
        particles.push({ x, y, r: 1 });
        if (x > far) far = x;
      }
    }
  }

  let frame = 0;
  let last = performance.now();
  const began = last;
  const step = (now: number) => {
    const dt = Math.min(now - last, 50);
    last = now;
    // How far the sweep has got, in canvas px from the edge it started at.
    const swept = ((now - began) / SWEEP_MS) * far;
    const jitter = dt / 8;
    const next: Particle[] = [];
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of particles) {
      const loose = from === "start" ? p.x <= swept : p.x >= far - swept;
      if (loose) {
        p.x += Math.random() > 0.5 ? jitter : -jitter;
        p.y += Math.random() > 0.5 ? jitter : -jitter;
        p.r -= (dt / LIFE_MS) * 2 * Math.random();
        if (p.r <= 0) continue;
      }
      ctx.fillRect(p.x, p.y, p.r, p.r);
      next.push(p);
    }
    particles = next;
    if (particles.length > 0) frame = requestAnimationFrame(step);
    else onDone?.();
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
