const CARDS = [
  { title: "Projects", body: "12 active" },
  { title: "Reviews", body: "3 waiting" },
  { title: "Deploys", body: "Last one 4m ago" },
];

export function HoverCards() {
  return (
    <div className="cards">
      {CARDS.map((card) => (
        <div key={card.title} className="card">
          <h3>{card.title}</h3>
          <p>{card.body}</p>
        </div>
      ))}
    </div>
  );
}
