// The bar and Agentation, as the original test page rendered them: the hook in
// the parent, <Agentation> as its child. Browser only (the inspector's modules
// read `window` as they load); boot.tsx loads it.

import { Agentation } from "agentation";
import { useMotionInspector } from "./index";

export default function Inspector() {
  const motion = useMotionInspector();
  return <Agentation {...motion.agentationProps} />;
}
