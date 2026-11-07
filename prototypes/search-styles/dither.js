// PROTOTYPE (style exploration, #228). Throwaway: not production code.
// Draws part of an image as print dots (halftone) or 1-bit ordered dither on a
// canvas. Reacts to touch and scroll, pauses off screen, and draws once with
// reduced motion. Our own material only (DESIGN.md): never card art.
(function () {
  const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cache = new Map();

  function loadImage(src) {
    if (!cache.has(src))
      cache.set(
        src,
        new Promise((ok, fail) => {
          const img = new Image();
          img.onload = () => ok(img);
          img.onerror = fail;
          img.src = src;
        }),
      );
    return cache.get(src);
  }

  async function mount(canvas, opts) {
    const o = Object.assign(
      {
        cell: 5,
        shape: "dot",
        fg: "#d9d9d9",
        pad: 0.06,
        tone: 0.45,
        fade: 0,
        react: true,
        scroll: true,
        align: "center",
      },
      opts,
    );
    const img = await loadImage(o.src);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ctx = canvas.getContext("2d");
    let W, H, cols, rows, ink;

    function sample() {
      const rect = canvas.getBoundingClientRect();
      W = rect.width;
      H = rect.height;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      cols = Math.floor(W / o.cell);
      rows = Math.floor(H / o.cell);
      const off = document.createElement("canvas");
      off.width = cols;
      off.height = rows;
      const octx = off.getContext("2d", { willReadFrequently: true });
      octx.fillStyle = "#fff";
      octx.fillRect(0, 0, cols, rows);
      const [sx, sy, sw, sh] = o.crop || [0, 0, img.width, img.height];
      const availW = cols * (1 - o.pad * 2);
      const availH = rows * (1 - o.pad * 2);
      const s = Math.min(availW / sw, availH / sh);
      const dw = sw * s;
      const dh = sh * s;
      const dx = o.align === "left" ? cols * o.pad : (cols - dw) / 2;
      octx.drawImage(img, sx, sy, sw, sh, dx, (rows - dh) / 2, dw, dh);
      const px = octx.getImageData(0, 0, cols, rows).data;
      ink = new Float32Array(cols * rows);
      for (let i = 0; i < cols * rows; i++) {
        const l = (px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114) / 255;
        const x = i % cols;
        const y = (i / cols) | 0;
        // Tone: a soft light falling from the top-left, plus a little grain, so
        // flat black ink still prints as a range of dot sizes, like a press.
        const light = 1 - o.tone * ((x / cols) * 0.4 + (y / rows) * 0.6);
        const grain = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1) * 0.08;
        let v = (1 - l) * light + Math.abs(grain) * (1 - l);
        if (o.fade) {
          const ex = Math.min(x, cols - 1 - x) / (cols * o.fade);
          const ey = Math.min(y, rows - 1 - y) / (rows * o.fade);
          v *= Math.min(1, ex, ey);
        }
        ink[i] = Math.max(0, Math.min(1, v));
      }
    }

    // Touch: a finger presses the ink outward, then it springs back.
    const p = { x: -999, y: -999, s: 0, target: 0, v: 0 };
    let scrollK = 0;
    let visible = true;
    let raf = 0;

    function draw() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = o.fg;
      const R = 72;
      const phase = scrollK;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          let v = ink[y * cols + x];
          const cx = x * o.cell + o.cell / 2;
          const cy = y * o.cell + o.cell / 2;
          let ox = 0;
          let oy = 0;
          if (p.s > 0.001) {
            const dx = cx - p.x;
            const dy = cy - p.y;
            const d = Math.hypot(dx, dy);
            if (d < R) {
              const f = (1 - d / R) * p.s;
              v = Math.min(1, v + f * 0.55);
              ox = (dx / (d || 1)) * f * 6;
              oy = (dy / (d || 1)) * f * 6;
            }
          }
          if (v <= 0.02) continue;
          if (o.shape === "bayer") {
            const t = BAYER4[(y % 4) * 4 + (x % 4)];
            if (v > (t + phase) % 1)
              ctx.fillRect(x * o.cell + ox, y * o.cell + oy, o.cell - 1, o.cell - 1);
          } else {
            const r = Math.sqrt(v) * o.cell * 0.62 * (1 - phase * 0.35);
            ctx.beginPath();
            ctx.arc(cx + ox, cy + oy, r, 0, 6.2832);
            ctx.fill();
          }
        }
      }
    }

    function tick() {
      raf = 0;
      // Critically damped spring toward the target strength.
      const k = 0.18;
      p.v = p.v * 0.62 + (p.target - p.s) * k;
      p.s += p.v;
      draw();
      if (visible && (Math.abs(p.target - p.s) > 0.002 || Math.abs(p.v) > 0.002))
        raf = requestAnimationFrame(tick);
    }
    const kick = () => {
      if (!raf && visible) raf = requestAnimationFrame(tick);
    };

    sample();
    draw();
    if (reduce) return;

    new ResizeObserver(() => {
      sample();
      draw();
    }).observe(canvas);
    new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) kick();
    }).observe(canvas);

    if (o.react) {
      const at = (e) => {
        const r = canvas.getBoundingClientRect();
        p.x = e.clientX - r.left;
        p.y = e.clientY - r.top;
      };
      canvas.addEventListener("pointerdown", (e) => {
        at(e);
        p.target = 1;
        kick();
      });
      canvas.addEventListener("pointermove", (e) => {
        if (p.target > 0) {
          at(e);
          kick();
        }
      });
      const up = () => {
        p.target = 0;
        kick();
      };
      canvas.addEventListener("pointerup", up);
      canvas.addEventListener("pointercancel", up);
      canvas.addEventListener("pointerleave", up);
    }
    if (o.scroll) {
      addEventListener(
        "scroll",
        () => {
          scrollK = Math.min(1, scrollY / 900);
          kick();
        },
        { passive: true },
      );
    }
  }

  window.Dither = { mount };
})();
