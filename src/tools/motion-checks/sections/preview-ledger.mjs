import { page, wait, check, section, BASE, TEST_PAGE } from "../harness.mjs";

// ================================================================ /preview: a ledger opened in any frame can be read
section("preview-ledger", async () => {
  await page.goto(`${BASE}/preview`);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  // A handle, not a locator: a locator would find the next closed one after the click.
  const toggle = await page.locator("form button[aria-expanded='false']").first().elementHandle();
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  await wait(600);
  // Its last row is what a press at that spot reaches: not cut off by the frame.
  const lastRow = await toggle.evaluate((b) => {
    const dd = [...b.closest("[class*=frame]").querySelectorAll("dl dd")].at(-1);
    if (!dd) return { found: false };
    const r = dd.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + 4, r.top + r.height / 2);
    return { found: true, reachable: !!hit && dd.contains(hit) };
  });
  await page.goto(TEST_PAGE);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  check(
    "/preview: a ledger opened in a frame without reserved room shows all its rows",
    lastRow.found && lastRow.reachable,
    JSON.stringify(lastRow),
  );
});
