"use client";

// The inspector's own test page (/motion-test, development only): eight kinds
// of motion and a page-load intro, each one a case the inspector has to slow,
// freeze, record and describe, and a section of things that are hard to pick. `npm run motion:check` drives it; its class
// names and data attributes are that script's selectors. Copied from
// ~/agentation-motion (README.md, "Where it came from").

import { useEffect, useRef, useState } from "react";
import { AccountMenu } from "./AccountMenu";
import { DismissNotice } from "./DismissNotice";
import { FeedbackWidget } from "./FeedbackWidget";
import { HoverCards } from "./HoverCards";
import { PickingTargets } from "./PickingTargets";
import { RadioChoice } from "./RadioChoice";
import { RafBox } from "./RafBox";
import { SpringToggle } from "./SpringToggle";
import { SyncBadge } from "./SyncBadge";
import { TextTransitions } from "./TextTransitions";
import { ToastDemo } from "./ToastDemo";
import "./styles.css";

// Inline, so the intro starts before any script or stylesheet loads: it is what
// a page-load take (⇧L) has to catch from first paint.
const BOOT_BAR_CSS = `
.boot-bar {
  position: fixed;
  top: 0;
  left: 0;
  height: 3px;
  width: 100%;
  background: #3b5bdb;
  transform-origin: left;
  pointer-events: none;
  z-index: 50;
  animation: boot-fill 700ms cubic-bezier(0.23, 1, 0.32, 1) backwards, boot-out 300ms ease-in 700ms forwards;
}
@keyframes boot-fill { from { transform: scaleX(0); } }
@keyframes boot-out { to { opacity: 0; } }
`;

/** The bar fills, fades, and is removed once its fade ends. */
function BootBar() {
  const [gone, setGone] = useState(false);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The page can load after the intro finished; then no animationend comes.
    if (bar.current?.getAnimations().every((a) => a.playState === "finished")) setGone(true);
  }, []);

  if (gone) return null;
  return (
    <div
      ref={bar}
      className="boot-bar"
      data-boot-bar
      onAnimationEnd={(e) => {
        if (e.animationName === "boot-out") setGone(true);
      }}
    />
  );
}

export function MotionTestPage() {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: BOOT_BAR_CSS }} />
      <BootBar />

      <header className="header">
        <span className="logo">Motion test page</span>
        <AccountMenu />
      </header>

      <main className="main">
        <section className="section">
          <h2>1. Menu close (CSS transitions)</h2>
          <p>
            Open the Account menu, then close it. Opacity fades over 500ms with a slow ease-in,
            while scale finishes in 200ms, so the fade hangs after the shrink is done.
          </p>
        </section>

        <section className="section">
          <h2>2. Looping CSS animation</h2>
          <p>
            A pulsing dot on an infinite <code>@keyframes</code> loop.
          </p>
          <SyncBadge />
        </section>

        <section className="section">
          <h2>3. Hover transition</h2>
          <p>
            Hover a card: it lifts and its shadow grows over 150ms. The button lifts when the
            keyboard focuses it.
          </p>
          <HoverCards />
        </section>

        <section className="section">
          <h2>4. Web Animations toast</h2>
          <p>
            <code>element.animate()</code> enter, a 1600ms <code>setTimeout</code> hold, then an
            exit animation before it unmounts.
          </p>
          <ToastDemo />
        </section>

        <section className="section">
          <h2>5. requestAnimationFrame box</h2>
          <p>
            JS-driven: moves 200px over 1000ms using <code>performance.now()</code>, writing an
            inline transform each frame.
          </p>
          <RafBox />
        </section>

        <section className="section">
          <h2>6. Exit removed by setTimeout</h2>
          <p>
            Dismiss plays a 300ms CSS exit, and a 300ms <code>setTimeout</code> unmounts the notice.
            When slowed, the timer has to slow down too.
          </p>
          <DismissNotice />
          <RadioChoice />
        </section>

        <section className="section">
          <h2>7. Framer Motion spring</h2>
          <p>
            A spring on <code>x</code>, driven by Motion&apos;s JS frame loop.
          </p>
          <SpringToggle />
        </section>

        <section className="section">
          <h2>8. Feedback morph (for record and scrub)</h2>
          <p>
            A button that turns into a form, sends with a spinner, confirms, then closes. Record it
            with ⇧R, stop with ⇧R, and drag the timeline: removed elements, the typed text and the
            blur crossfades all come back.
          </p>
          <FeedbackWidget />
        </section>

        <section className="section">
          <h2>9. Picking</h2>
          <p>
            No motion: things that are hard to point at. A thin-stroke icon, two tiny dots, a notice
            caught mid-fade with clicks switched off, a covered element, and three that can&apos;t
            be seen.
          </p>
          <PickingTargets />
        </section>

        <TextTransitions />
      </main>
    </>
  );
}
