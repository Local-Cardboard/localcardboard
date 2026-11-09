import { createRoot } from "react-dom/client";
import { PANEL_ATTR } from "../dom";
import { Panel, type PanelProps } from "./Panel";
import { PANEL_CSS } from "./styles";

/** Mount the panel in its own shadow root, so page CSS can't reach it. */
export function mountPanel(props: PanelProps): () => void {
  const host = document.createElement("div");
  host.setAttribute(PANEL_ATTR, "");
  // Agentation skips anything inside [data-feedback-toolbar] (across shadow roots),
  // so annotation mode doesn't try to annotate our bar.
  host.setAttribute("data-feedback-toolbar", "");
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = PANEL_CSS;
  shadow.appendChild(style);
  const container = document.createElement("div");
  shadow.appendChild(container);
  document.body.appendChild(host);
  const root = createRoot(container);
  root.render(<Panel {...props} />);
  return () => {
    // Unmounting inside the host app's commit (StrictMode) races React; defer it.
    queueMicrotask(() => {
      root.unmount();
      host.remove();
    });
  };
}
