import { describe, expect, it } from "vitest";
import { OddRecordList } from "@/lib/odd-records";

const odd = (line: number) => ({
  file: "cardPrices.csv",
  line,
  problem: "price 'lots' isn't a number",
});

describe("OddRecordList", () => {
  it("keeps up to 10 odd records, in the order added", () => {
    const list = new OddRecordList();
    for (let line = 2; line <= 11; line += 1) list.add(odd(line));
    expect(list.records).toHaveLength(10);
    expect(list.records[0]).toEqual(odd(2));
    expect(list.records[9]).toEqual(odd(11));
  });

  it("stops the run at the 11th, naming the first three, and still lists all 11", () => {
    const list = new OddRecordList();
    for (let line = 2; line <= 11; line += 1) list.add(odd(line));
    expect(() => list.add({ ...odd(12), id: "e768c957-3a1f-42f5-853a-96942f645df5" })).toThrow(
      new Error(
        "more than 10 odd records, so the format may have changed; nothing was changed. " +
          "First problems: cardPrices.csv line 2: price 'lots' isn't a number; " +
          "cardPrices.csv line 3: price 'lots' isn't a number; " +
          "cardPrices.csv line 4: price 'lots' isn't a number",
      ),
    );
    // A failed run's log lists what was read, the 11th included.
    expect(list.records).toHaveLength(11);
  });
});
