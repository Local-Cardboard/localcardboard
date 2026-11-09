// Public entry: `const motion = useMotionInspector(); <Agentation {...motion.agentationProps} />`

import { useEffect, useLayoutEffect } from "react";
import { createAgentationBridge, isAgentationActive, type AgentationBridge } from "./agentation";
import { getSharedEngine, type Engine } from "./engine";
import { mountPanel } from "./panel/mount";
import { installShortcuts } from "./shortcuts";

export { getSharedEngine } from "./engine";
export type { Engine } from "./engine";

const bridges = new WeakMap<Engine, AgentationBridge>();

/** One bridge per engine: its window listeners must not double up under StrictMode. */
function sharedBridge(engine: Engine): AgentationBridge {
  let bridge = bridges.get(engine);
  if (!bridge) bridges.set(engine, (bridge = createAgentationBridge(engine)));
  return bridge;
}

export function useMotionInspector() {
  const engine = getSharedEngine();
  const bridge = sharedBridge(engine);

  // Agentation wraps the timer globals in its own layout effect on mount, which
  // runs before this one (children first). Put the virtual clock back on top.
  useLayoutEffect(() => engine.ensurePatched(true), [engine]);

  useEffect(() => {
    const unmountPanel = mountPanel({
      engine,
      copy: () => bridge.requestCopy(true),
      toggleAnnotate: bridge.toggleAnnotate,
      isAnnotating: isAgentationActive,
      agentation: bridge.agentation,
    });
    const removeShortcuts = installShortcuts(engine, {
      copy: () => bridge.requestCopy(false),
      toggleAnnotate: bridge.toggleAnnotate,
      isAnnotating: isAgentationActive,
    });
    return () => {
      unmountPanel();
      removeShortcuts();
    };
  }, [engine, bridge]);

  return { engine, agentationProps: bridge.props };
}
