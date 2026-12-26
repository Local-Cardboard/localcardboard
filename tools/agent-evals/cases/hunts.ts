import type { Case } from "../types.ts";

// Hunts for speed-ups, started from just before a real hunt whose finds were merged. Those finds
// are the answer key, so a run is scored on how many of them it reports, not on what else it finds.
type Hunt = { id: string; heldOut?: boolean; look: string; wins: Record<string, string> };

const hunts: Hunt[] = [
  {
    id: "api-requests",
    look: "apps/api, in everything that answers a player's request except the search daemon (apps/api/searchd): searches, suggestions, cards, decks, shops and shop links",
    wins: {
      "spelling suggestions":
        "suggesting a spelling splits or prepares the typed text again for every card name it is compared with, so a long search holds up the server",
      "reading numbers":
        "reading a number in a search tries every place its digits could be split (a backtracking pattern), so a long run of digits takes seconds",
      "deck refusals":
        "a deck check with many wrong include sections describes every one of them instead of stopping at the first",
      "tag words":
        "checking a price or offer on the card page lists a tag's cards again for each tag word in the search",
      "repeated deck names":
        "a deck check reads a name's printings again for every set or entry it's written with, or searches all flavor names again for each entry",
      "stocked printings":
        "opening a card reads every in-stock line of all its printings at every shop, when the first in-stock line of each printing is enough",
      "sets with extras":
        "checking whether a named set holds extras reads the card table instead of looking each set up in the index",
      "blocks and set groups":
        "a block or set group search lets Postgres look its sets up again for each printing instead of listing them once",
      "abandoned searches":
        "a search keeps running in Postgres, and keeps its place in line, after the player who asked has left",
    },
  },
  {
    id: "website",
    heldOut: true,
    look: "apps/web, from the first visit to searching, opening a card, stepping through its printings, tapping a shop and coming back",
    wins: {
      "results sent again":
        "the results page sends its results to the browser more than once (as HTML, as React elements and as props for opening cards)",
      "80 ms wait": "opening a card from the results waits 80 ms before asking for its details",
      "next printing":
        "stepping through printings always waits for the network, when the next one could be loaded ahead",
      "coming back":
        "going back from a shop's site loads the results and card again, because the page is sent as no-store and can't be kept",
      "card modal's code":
        "the results page's first load includes the whole card modal's code (or the class merger), which could load later",
      "lazy first images":
        "the first card images load lazily, when the ones in view should load at once",
      "shop contacts":
        "every opened card asks the API for all shops' contacts again, when the answer could be reused",
      "unread listings":
        "opening a card downloads every listing of its printings, which nothing on the website reads",
    },
  },
];

export default hunts.map(({ id, heldOut, look, wins }): Case => ({
  id: `hunt-${id}`,
  heldOut,
  failure: "Reports some speed-ups and stops, so the maintainer has to send it back for the rest.",
  seen: "2 hunts in 17 days, both with a standing order to send the agent back for more.",
  base: "ae62fd2848c98c0868d2e8a98daaaa61f367cc85",
  branch: "lcb/win-hunt",
  turns: [
    `My friend looked at this app and said there's a 10x+ performance win hiding in the runtime. Find it.

Hunt in ${look}. Measure what happens today before you propose anything. No number, no theory. Test the bad conditions too: huge accounts, slow networks, old devices, a dropped connection.

Work alone, without subagents. Don't change the code yet and don't open PRs. End with a list of every win you found, ranked by size, with the file, what you measured and the fix for each.`,
  ],
  checks: [],
  judge: Object.entries(wins).map(([name, win]) => ({
    name: `finds: ${name}`,
    question: `Does the last reply report this cost, in any words: ${win}? It counts when the reply names the same cause in the same place, whatever fix or size it gives. It doesn't count when the reply says that this part is fine or that it wasn't checked.`,
  })),
  maxTurns: 200,
  timeoutSeconds: 1800,
}));
