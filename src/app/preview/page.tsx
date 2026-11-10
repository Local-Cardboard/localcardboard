import type { Metadata } from "next";
import { notFound } from "next/navigation";
import styles from "./preview.module.css";

// The component preview page: each component Ronny has kept, in 375px frames,
// one per state, for him to check side by side over Tailscale before he
// approves it (docs/agents/design.md § Designing a component, step 4). A
// design tool, not part of the site. Its components load with require() inside
// the check, as /motion-test does, so production builds answer 404 and hold
// none of them.

export const metadata: Metadata = {
  title: "Component preview · Local Cardboard",
  robots: { index: false },
};

export default function PreviewPage() {
  // The whole page sits inside this check, so a production build drops it and its require()s.
  if (process.env.NODE_ENV === "development") {
    /* eslint-disable @typescript-eslint/no-require-imports -- loaded only in development, see above */
    const { previewComponents } = require("./approved") as typeof import("./approved");
    const { siteFont } =
      require("@/components/site-font") as typeof import("@/components/site-font");
    /* eslint-enable @typescript-eslint/no-require-imports */

    return (
      <div className={styles.page}>
        <header className={styles.label}>
          <h1>Component preview</h1>
          <p>Each kept component at phone width, one frame per state.</p>
        </header>

        {previewComponents.map((component) => (
          <section key={component.name} className={styles.component}>
            <div className={styles.label}>
              <h2>
                {component.name} <span>{component.status}</span>
              </h2>
              {component.note && <p>{component.note}</p>}
            </div>

            {component.roles && (
              <div className={styles.label}>
                <h3>Which colour role each part uses</h3>
                <table className={styles.roles}>
                  <tbody>
                    {component.roles.map((row) => (
                      <tr key={row.part}>
                        <td>{row.part}</td>
                        <td>
                          {row.roles.map((role) => (
                            <span key={role} className={styles.role}>
                              <span className={styles.swatch}>
                                <span style={{ background: `var(--color-${role})` }} />
                              </span>
                              {role}
                            </span>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className={styles.states}>
              {component.states.map((state) => (
                <figure key={state.label} className={styles.state}>
                  <figcaption className={styles.label}>{state.label}</figcaption>
                  <div className={styles.pair}>
                    {/* With a comparison on, every frame is drawn twice: as it was, and as it is. */}
                    {component.before && (
                      <div className={`${styles.side} ${styles.before}`}>
                        <span className={styles.label}>Before</span>
                        <div
                          className={styles.frame}
                          style={{ ...siteFont, minHeight: state.height }}
                        >
                          {state.render()}
                        </div>
                      </div>
                    )}
                    <div className={styles.side}>
                      {component.before && <span className={styles.label}>After</span>}
                      <div
                        className={styles.frame}
                        style={{ ...siteFont, minHeight: state.height }}
                      >
                        {state.render()}
                      </div>
                    </div>
                  </div>
                </figure>
              ))}
            </div>
          </section>
        ))}
      </div>
    );
  }
  notFound();
}
