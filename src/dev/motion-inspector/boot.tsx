// Starting the inspector in this Next app (src/instrumentation-client.ts calls
// these, in development only). The original Vite test page rendered
// <Agentation> inside its own app; here it gets a React root of its own, so the
// site's layout carries nothing of it.

import { Agentation } from "agentation";
import { createRoot } from "react-dom/client";
import { useMotionInspector } from "./index";

function Inspector() {
  const motion = useMotionInspector();
  return <Agentation {...motion.agentationProps} />;
}

/**
 * Mount the bar and Agentation once the page has loaded, after React has
 * hydrated the site's own markup: nodes added to <body> earlier would be in
 * hydration's way.
 */
export function mountWhenLoaded(): void {
  const mount = () => {
    const host = document.createElement("div");
    host.setAttribute("data-motion-inspector-root", "");
    document.body.appendChild(host);
    createRoot(host).render(<Inspector />);
  };
  if (document.readyState === "complete") mount();
  else window.addEventListener("load", mount, { once: true });
}
