import { useRef } from "react";

const DURATION = 1000;
const DISTANCE = 200;
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

// JS-driven: requestAnimationFrame + performance.now, writes inline transform each frame.
export function RafBox() {
  const boxRef = useRef<HTMLDivElement>(null);
  const forward = useRef(true);
  const running = useRef(false);

  const run = () => {
    if (running.current) return;
    running.current = true;
    const from = forward.current ? 0 : DISTANCE;
    const to = forward.current ? DISTANCE : 0;
    const start = performance.now();
    const tick = () => {
      const t = Math.min(1, (performance.now() - start) / DURATION);
      const x = from + (to - from) * easeOutCubic(t);
      if (boxRef.current) boxRef.current.style.transform = `translateX(${x}px)`;
      if (t < 1) requestAnimationFrame(tick);
      else {
        running.current = false;
        forward.current = !forward.current;
      }
    };
    requestAnimationFrame(tick);
  };

  return (
    <div className="track-demo">
      <button type="button" className="button" onClick={run}>
        Run rAF box
      </button>
      <div className="track">
        <div ref={boxRef} className="raf-box" data-raf-box />
      </div>
    </div>
  );
}
