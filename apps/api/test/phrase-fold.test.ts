import { expect, it } from "vitest";
import { phraseValueCaseFolded } from "@/db/fold";

// A quoted phrase's capitals, as the search daemon and Postgres both match them (LCB-159).

it("lowers each letter of a quoted phrase on its own", () => {
  expect(phraseValueCaseFolded("ΑΣ ΟΔΟΣ")).toBe("ασ οδοσ");
  expect(phraseValueCaseFolded("İSTANBUL")).toBe("istanbul");
  expect(phraseValueCaseFolded("Æther Vial")).toBe("aether vial");
  expect(phraseValueCaseFolded("LIM-DÛL THE NECROMANCER")).toBe("lim-dûl the necromancer");
});
