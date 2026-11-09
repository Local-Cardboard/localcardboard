import { useState } from "react";
import { motion } from "motion/react";

// Framer Motion spring on `x`: runs on Motion's JS frameloop (not WAAPI).
export function SpringToggle() {
  const [on, setOn] = useState(false);
  return (
    <div className="track-demo">
      <button type="button" className="button" onClick={() => setOn((v) => !v)}>
        Toggle spring
      </button>
      <div className="track">
        <motion.div
          className="spring-box"
          data-spring-box
          animate={{ x: on ? 200 : 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 18 }}
        />
      </div>
    </div>
  );
}
