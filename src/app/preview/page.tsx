import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { approvedComponents } from "./approved";
import styles from "./preview.module.css";

// The component preview page: each component Ronny approved in Paper, in 375px
// frames, one per state, for him to click around in his browser over Tailscale
// (docs/agents/design.md § Designing a component, step 4). A design tool, not
// part of the site: production builds answer 404.

export const metadata: Metadata = {
  title: "Component preview · Local Cardboard",
  robots: { index: false },
};

export default function PreviewPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className={styles.page}>
      <header className={styles.label}>
        <h1>Component preview</h1>
        <p>Each approved component at phone width, one frame per state.</p>
      </header>

      {approvedComponents.length === 0 ? (
        <p className={styles.label}>
          No approved components yet. Each one appears here once Ronny approves it in Paper.
        </p>
      ) : (
        approvedComponents.map((component) => (
          <section key={component.name} className={styles.component}>
            <h2 className={styles.label}>
              {component.name} <span>{component.approved}</span>
            </h2>
            <div className={styles.states}>
              {component.states.map((state) => (
                <figure key={state.label} className={styles.state}>
                  <figcaption className={styles.label}>{state.label}</figcaption>
                  <div className={styles.frame}>{state.render()}</div>
                </figure>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
