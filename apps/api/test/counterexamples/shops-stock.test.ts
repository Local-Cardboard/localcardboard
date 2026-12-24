import { afterEach, describe, expect, it, vi } from "vitest";
import { openAt } from "@/lib/schedule";

// Laws of shops and their stock that don't hold today, each with an input the code accepts
// and what then goes wrong. A test here goes red once its law holds: make it a plain `it`
// then, and move it beside the tests of the code it covers.

afterEach(() => void vi.useRealTimers());

describe("a shop's hours", () => {
  it.fails("end once on the night the clocks go back, when it closes at 1:30 am", () => {
    const hours = { mon: [], tue: [], wed: [], thu: [], fri: [], sun: [] };
    const schedule = {
      timeZone: "America/Chicago",
      hours: { ...hours, sat: [["12:00", "01:30"] as [string, string]] },
    };
    const at = (time: string) => openAt(schedule, new Date(`2026-11-01T${time}:00Z`));
    // 1:15 and 1:45 am in summer time, then both again in winter time.
    const night = [at("06:15"), at("06:45"), at("07:15"), at("07:45")];
    expect(night.join(" ").match(/open( open)*/g)).toHaveLength(1);
  });
});
