import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadShops } from "@/db/shops";
import { checkStock } from "@/tools/check-stock";
import { sendStockAlerts } from "@/tools/send-stock-alerts";
import { resetShops } from "./db";
import { sendAsEarlier } from "./earlier-stock-sender";
import { withTestDatabase } from "./import-helpers";
import { testShops } from "./search-fixtures";

// The server can go back to a release whose sender closes the last alert it read and names a record
// without an ID by those that are left. Once a check has recorded a delivery and that sender has
// sent all it has, the receiver has no alert of the shop open, also after this version runs again.
// While the shop is overdue, one stays open.
// Two cases can't be told from the file, and end the same way if the server never goes back:
// - someone deleted the record of an alert that was sent
// - this version can't tell which alert a record is. Then it says so on each run.
// Bounds: every history of up to three records by turns, the first few without an ID, all at one
// time or a millisecond apart, with any of them sent, a failed try after that or not, and any of
// them deleted. Then a check, and the earlier sender for one notice or for all.
const slug = "test-downtown";
const START = Date.parse("2026-11-01T12:01:00Z");
const DAY = 86_400_000;

const database = withTestDatabase(async (opened) => {
  await resetShops(opened);
  await loadShops(opened.db, testShops);
});
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "stock-rollback-"));
  vi.spyOn(console, "log").mockReturnValue(undefined);
  vi.spyOn(console, "error").mockReturnValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

function* histories() {
  for (let count = 1; count <= 3; count++)
    for (let older = 0; older <= count; older++)
      for (const apart of [0, 1])
        for (let sent = 0; sent <= count; sent++)
          for (const failed of [false, true])
            for (let left = 1; left < 1 << count; left++)
              for (const overdue of [false, true])
                yield { count, older, apart, sent, failed, left, overdue };
}

it("leaves no alert open that a delivery closed, whichever version sends", async () => {
  const [history, progress] = [".jsonl", ".sent.json"].map((end) => join(directory, slug + end));
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);
  const write = (path: string, text: string | undefined) =>
    text === undefined ? rmSync(path, { force: true }) : writeFileSync(path, text);
  let open = new Set<string>();
  let notices = 0;
  let minute = Date.parse("2028-01-01T00:00:00Z");
  const accept = (state: string, id: string) => {
    notices++;
    if (state === "ok") open.delete(id);
    else open.add(id);
  };
  const earlier = () => sendAsEarlier(directory, slug, accept);
  const send = (status = 200) =>
    sendStockAlerts({
      directory,
      url: "http://127.0.0.1/",
      now: new Date((minute += 600_000)),
      send: async (_, init) => {
        const { state, alert_uid } = JSON.parse(init!.body as string);
        if (status === 200) accept(state, alert_uid.slice(`stock:${slug}:`.length));
        return new Response(null, { status });
      },
    });
  // Returns whether the last run could read everything.
  const drain = async (run: () => unknown) => {
    for (;;) {
      const before = notices;
      const good = await run();
      if (notices === before) return good;
    }
  };
  const check = (now: number, overdue: boolean) =>
    checkStock(database.db, {
      ...{ slug, directory, now: new Date(now), service: () => "unavailable" as const },
      firstDay: overdue ? "2026-01-01" : "2100-01-01",
    }).then(
      () => true,
      () => false,
    );

  let cases = 0;
  for (const given of histories()) {
    const { count, older, apart, sent, failed, left, overdue } = given;
    const rows = Array.from({ length: count }, (_, n) => ({
      ...(n < older ? {} : { id: `x${n}` }),
      ...{ event: n % 2 ? "recovery" : "alert", source: `stock:${slug}`, due: "2026-11-01" },
      ...{ checkedAt: new Date(START + n * apart).toISOString(), issue: n % 2 ? null : "missed" },
    }));
    // Each one's time is free, as is the time after it.
    const names = rows.map((row, n) => row.id ?? new Date(START + n).toISOString());
    const lines = rows.map((row) => JSON.stringify(row) + "\n");
    open = new Set();
    write(progress!, undefined);
    write(history!, lines.join(""));
    for (let n = 0; n < sent; n++) earlier();
    if (failed) await send(500);
    write(history!, lines.filter((_, n) => left & (1 << n)).join(""));
    const deleted = names.filter((_, n) => !(left & (1 << n)));
    await check(START + DAY, overdue);
    const start = [read(history!), read(progress!), open] as const;
    const goOn = async () => {
      await drain(send);
      const good = await check(START + DAY + 600_000, false);
      return {
        good,
        sends: await drain(send),
        left: [...open].filter((id) => !deleted.includes(id)),
      };
    };
    const stays = await goOn();
    for (const all of [false, true]) {
      write(history!, start[0]);
      write(progress!, start[1]);
      open = new Set(start[2]);
      const label = JSON.stringify({ ...given, all });
      if (all) await drain(earlier);
      else earlier();
      const known = (id: string) => deleted.includes(id) || stays.left.includes(id);
      if (all && overdue) expect(open.size, label).toBeGreaterThan(0);
      if (all && !overdue)
        expect(
          [...open].filter((id) => !known(id)),
          label,
        ).toEqual([]);
      const after = await goOn();
      expect(
        after.left.filter((id) => !known(id)),
        label,
      ).toEqual([]);
      // What stays open is never silent.
      if (after.left.length > 0) expect([after.good, after.sends], label).toEqual([false, false]);
      cases++;
    }
  }
  expect(cases).toBe(2288);
}, 120_000);
