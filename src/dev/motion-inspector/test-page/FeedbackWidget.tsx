import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";

type Stage = "closed" | "open" | "sending" | "sent";

const swap = {
  initial: { opacity: 0, filter: "blur(4px)" },
  animate: { opacity: 1, filter: "blur(0px)" },
  exit: { opacity: 0, filter: "blur(4px)" },
  transition: { duration: 0.2, ease: [0.23, 1, 0.32, 1] as const },
};

// A button that morphs into a form, sends (spinner), confirms, and closes:
// elements mount and unmount, a typed value, Motion layout + blur crossfades.
export function FeedbackWidget() {
  const [stage, setStage] = useState<Stage>("closed");
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (stage === "open") inputRef.current?.focus();
    if (stage === "sending") {
      const id = setTimeout(() => setStage("sent"), 900);
      return () => clearTimeout(id);
    }
    if (stage === "sent") {
      const id = setTimeout(() => {
        setStage("closed");
        setText("");
      }, 1300);
      return () => clearTimeout(id);
    }
  }, [stage]);

  return (
    <div className="feedback-demo">
      <motion.div
        layout
        className="feedback"
        data-feedback
        data-stage={stage}
        style={{ borderRadius: 12 }}
        transition={{ type: "spring", bounce: 0.15, duration: 0.45 }}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          {stage === "closed" && (
            <motion.button
              key="trigger"
              type="button"
              className="feedback-trigger"
              onClick={() => setStage("open")}
              {...swap}
            >
              Feedback
            </motion.button>
          )}
          {(stage === "open" || stage === "sending") && (
            <motion.form
              key="form"
              className="feedback-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (stage === "open") setStage("sending");
              }}
              {...swap}
            >
              <textarea
                ref={inputRef}
                className="feedback-input"
                placeholder="What could be better?"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <div className="feedback-actions">
                <button
                  type="button"
                  className="feedback-cancel"
                  onClick={() => setStage("closed")}
                >
                  Cancel
                </button>
                <button type="submit" className="feedback-send" disabled={stage === "sending"}>
                  {stage === "sending" ? <span className="spinner" aria-label="Sending" /> : "Send"}
                </button>
              </div>
            </motion.form>
          )}
          {stage === "sent" && (
            <motion.div key="sent" className="feedback-sent" role="status" {...swap}>
              Thanks — got it.
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}
