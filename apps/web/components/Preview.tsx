"use client";

import { useState } from "react";
import type { Reply } from "@lcb/contracts";

export function Preview({ reply }: { reply: Reply<"GET /api/suggest"> }) {
  const [expanded, setExpanded] = useState(false);
  if (!reply.ok) return <p role="alert">{reply.message}</p>;
  if (reply.mode !== "name" || !reply.names.length) return <p>No suggestions</p>;
  const visible = expanded ? reply.names : reply.names.slice(0, 4);
  return (
    <section>
      <ul>
        {visible.map((item) => (
          <li key={item.cardKey}>{item.name}</li>
        ))}
      </ul>
      {reply.names.length > 4 && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show fewer" : "Show all"}
        </button>
      )}
    </section>
  );
}
