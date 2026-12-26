import { describe, expect, it } from "vitest";
import { readArea } from "@/lib/command-args";

describe("readArea", () => {
  const PLACE = "--place takes a latitude from -90 to 90 and a longitude from -180 to 180";

  it("reads a place and a distance, and none without either", () => {
    expect(readArea("36.154,-95.9928", "10")).toEqual({
      place: { lat: 36.154, lng: -95.9928 },
      miles: 10,
    });
    expect(readArea("-90,180", "0.5")).toEqual({ place: { lat: -90, lng: 180 }, miles: 0.5 });
    // Still a number of metres, so still an area.
    expect(readArea("90,-180", "1e305")).toEqual({ place: { lat: 90, lng: -180 }, miles: 1e305 });
    expect(readArea(undefined, undefined)).toBeUndefined();
  });

  it.each([
    "999,999",
    "91,0",
    "-90.5,0",
    "0,180.5",
    "0,-181",
    "Infinity,0",
    ",",
    "36.154,",
    ",-95.9928",
    " ,1",
    "36.154",
    "1,2,3",
    "a,b",
    "",
  ])("refuses %j, which is no place on the earth", (place) => {
    expect(() => readArea(place, "10")).toThrow(`${PLACE}, such as 36.154,-95.9928, not ${place}`);
  });
});
