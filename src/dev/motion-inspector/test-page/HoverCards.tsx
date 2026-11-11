import styles from "./hover-cards.module.css";

const CARDS = [
  { title: "Projects", body: "12 active" },
  { title: "Reviews", body: "3 waiting" },
  { title: "Deploys", body: "Last one 4m ago" },
];

export function HoverCards() {
  return (
    <>
      <div className="cards">
        {CARDS.map((card) => (
          <div key={card.title} className="card">
            <h3>{card.title}</h3>
            <p>{card.body}</p>
          </div>
        ))}
      </div>
      {/* A look reached through a transition by keyboard focus, not the pointer. */}
      <button type="button" className="button focus-lift">
        Tab to me
      </button>
      {/* Set by a CSS-module rule, where the rest of the page is global. */}
      <span className={styles.nudge}>Hover to nudge</span>
    </>
  );
}
