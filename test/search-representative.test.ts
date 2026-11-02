import { describe, expect, it } from "vitest";
import { database, printings, searchData } from "./search-data";
import { editedLine, loadPrintings, searchLine, searchLines } from "./search-fixtures";

// Which printing stands for a card without stock or prefer: (#133; decision 69): from
// the card's printings that match the search, the newest released is:default printing,
// else the newest released; English first; unreleased previews only when nothing else
// matches. Lightning Bolt's two fixture printings, lea 161 (1993) and m11 149 (2010),
// are both default; the made-up ones below are other Lightning Bolt printings.

searchData({ printings: searchLines, control: "Shock" });

const m11 = searchLine("Lightning Bolt", "m11");

// A made-up Lightning Bolt printing in set `set`, collector number s<n>, released on
// `released`, with `changes` on top: default, English, as m11's is, unless they say not.
const bolt = (n: number, set: string, released: string, changes: Record<string, unknown> = {}) =>
  editedLine(m11, n, { set, released_at: released, ...changes });

// Not default: a borderless frame, Scryfall's commonest atypical printing.
const borderless = { border_color: "borderless" };
const japanese = { lang: "ja" };

// Lightning Bolt's printing as "set number". !"Lightning Bolt" also finds Emeritus of
// Conflict // Lightning Bolt, by its back face.
const shownBolt = async (text: string) =>
  (await printings(`!"Lightning Bolt" ${text}`))
    .filter((shown) => shown.startsWith("Lightning Bolt "))
    .map((shown) => shown.replace("Lightning Bolt ", ""));

describe("the representative printing", () => {
  it("is one of the card's printings that match the search", async () => {
    expect(await shownBolt("")).toEqual(["m11 149"]);
    expect(await shownBolt("s:lea")).toEqual(["lea 161"]);
    expect(await shownBolt("year<2000")).toEqual(["lea 161"]);
  });

  it("is the newest released is:default printing, else the newest released", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2020-01-01", borderless),
      bolt(2, "zzb", "2021-01-01", borderless),
    ]);
    expect(await shownBolt("")).toEqual(["m11 149"]);
    expect(await shownBolt("year>2015")).toEqual(["zzb s2"]);
    expect(await shownBolt("-s:zzb year>2015")).toEqual(["zza s1"]);
  });

  it("is English when an English printing matches", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2020-01-01", japanese),
      bolt(2, "zzb", "2021-01-01", borderless),
      bolt(3, "zzc", "2022-01-01", japanese),
    ]);
    expect(await shownBolt("")).toEqual(["m11 149"]);
    // English comes before default: a newer default Japanese printing loses to an
    // English one that isn't default.
    expect(await shownBolt("year>2015")).toEqual(["zzb s2"]);
    expect(await shownBolt("lang:ja")).toEqual(["zzc s3"]);
    expect(await shownBolt("-s:zzb year>2015")).toEqual(["zzc s3"]);
  });

  it("is an unreleased preview only when no released printing matches", async () => {
    await loadPrintings(database, [
      bolt(1, "zza", "2099-01-01"),
      bolt(2, "zzb", "2021-01-01", { ...borderless, ...japanese }),
    ]);
    // A released printing, even one neither English nor default, beats a preview.
    expect(await shownBolt("year>2015")).toEqual(["zzb s2"]);
    expect(await shownBolt("s:zza")).toEqual(["zza s1"]);
  });

  it("settles printings released the same day by set code, then collector number", async () => {
    await loadPrintings(database, [
      bolt(1, "zzb", "2021-01-01"),
      bolt(2, "zza", "2021-01-01"),
      bolt(3, "zza", "2021-01-01"),
    ]);
    expect(await shownBolt("")).toEqual(["zza s2"]);
    expect(await shownBolt("-cn:s2")).toEqual(["zza s3"]);
    expect(await shownBolt("s:zzb or s:m11")).toEqual(["zzb s1"]);
  });
});
