"use client";

import { useState } from "react";
import { Button } from "../../components/ui/button";
import { CardModal } from "../../components/ui/card-modal";
import { cardModalMeta } from "../../components/ui/card-modal.meta";
import { sampleCard, sampleContacts } from "../card-details/samples";
import { Cell, Component } from "./cell";

const samples = [
  { label: "Several printings", card: "bolt" },
  { label: "Longest name", card: "asmor" },
  { label: "No shops", card: "strike" },
  { label: "Loading", card: "bolt", status: "loading" },
  { label: "First load failed", card: "bolt", status: "failed" },
  { label: "Next one failed", card: "bolt", status: "failed", loaded: true },
  { label: "Printing gone", card: "bolt", status: "gone" },
  { label: "Card missing", card: "bolt", status: "missing" },
] as const;

/** One made-up card, with whichever printing is selected. */
export function SampleModal({
  card,
  status = "ready",
  loaded = status === "ready",
  onClose,
}: {
  card: string;
  status?: "ready" | "loading" | "failed" | "gone" | "missing";
  /** Whether the card's first printing loaded before this happened. */
  loaded?: boolean;
  onClose: () => void;
}) {
  const [printing, setPrinting] = useState<string>();
  const [now, setNow] = useState(status);
  const reply = sampleCard(card, now === "failed" ? undefined : printing);
  if (reply.status !== "found") return null;
  const { details } = reply;
  const { printings } = details;
  return (
    <CardModal
      name={details.card.name}
      details={loaded || now === "ready" ? details : undefined}
      printings={now === "missing" ? [] : printings}
      printing={
        printing ?? (now === "failed" ? printings[1]?.scryfallId : details.printing.scryfallId)
      }
      status={now}
      contacts={sampleContacts}
      link="/kitchen-sink"
      onPrintingChange={(id) => {
        setPrinting(id);
        setNow("ready");
      }}
      onRetry={() => setNow("ready")}
      onClose={onClose}
    />
  );
}

export function Modals() {
  const [shown, setShown] = useState<(typeof samples)[number]>();
  return (
    <Component meta={cardModalMeta}>
      <Cell label="every state, with made-up shops and no card images">
        <div className="flex flex-wrap gap-3">
          {samples.map((sample) => (
            <Button key={sample.label} variant="secondary" onClick={() => setShown(sample)}>
              {sample.label}
            </Button>
          ))}
        </div>
      </Cell>
      {shown && <SampleModal {...shown} onClose={() => setShown(undefined)} />}
    </Component>
  );
}
