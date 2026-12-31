import { sampleCard } from "../app/card-details/samples";
import type { CardDetails } from "../components/ui/card-modal/context";

/** The made-up card with this ID. */
export function sampleDetails(card: string): CardDetails {
  const sample = sampleCard(card);
  if (sample.status !== "found") throw new Error("The sample is missing");
  return sample.details;
}

/** What `CardProvider` needs to show a card that has loaded. */
export const cardProps = (details: CardDetails) => ({
  details,
  printings: details.printings,
  printing: details.printing.scryfallId,
  status: "ready" as const,
  link: "/",
  onRetry() {},
  onPrintingChange() {},
  onClose() {},
});
