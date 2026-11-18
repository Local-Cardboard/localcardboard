import { useRef, useState } from "react";

// Web Animations API: enter, hold (setTimeout), exit, then unmount on `finished`.
export function ToastDemo() {
  const [visible, setVisible] = useState(false);
  const toastRef = useRef<HTMLDivElement>(null);
  const busy = useRef(false);

  const show = () => {
    if (busy.current) return;
    busy.current = true;
    setVisible(true);
    requestAnimationFrame(() => {
      const el = toastRef.current;
      if (!el) return;
      el.animate(
        [
          { opacity: 0, transform: "translateY(8px) scale(0.98)" },
          { opacity: 1, transform: "translateY(0) scale(1)" },
        ],
        { duration: 240, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "both" },
      );
      setTimeout(() => {
        const exit = el.animate(
          [
            { opacity: 1, transform: "translateY(0) scale(1)" },
            { opacity: 0, transform: "translateY(4px) scale(0.98)" },
          ],
          { duration: 180, easing: "ease-in", fill: "forwards" },
        );
        // A cancelled exit rejects; the button works again either way.
        exit.finished.then(
          () => {
            setVisible(false);
            busy.current = false;
          },
          () => {
            busy.current = false;
          },
        );
      }, 1600);
    });
  };

  return (
    <div className="toast-demo">
      <button type="button" className="button" onClick={show}>
        Show toast
      </button>
      {visible && (
        <div ref={toastRef} className="toast" role="status" data-toast>
          Changes saved
        </div>
      )}
    </div>
  );
}
