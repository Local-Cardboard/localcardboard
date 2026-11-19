import { describe, expect, it } from "vitest";
import {
  checkIconButton,
  croppedBox,
  iconButtonsIn,
  iconMargins,
  readIcon,
} from "../src/lib/icons/optical-balance";

// Paper's get_jsx of buttons on the Button board (Nov 19, 2026), trimmed to the
// attributes the check reads.
const seeAllShopsBefore = `<div id="XOM-1" style={{ alignItems: 'center', gap: 'var(--spacing-2)', paddingBlock: 'var(--spacing-3)', paddingInline: 'var(--spacing-4)' }}>
  <div id="XOP-1" style={{ fontSize: 'var(--text-label)' }}>See all shops</div>
  <svg width="20" height="20" viewBox="0 0 24 24" id="XON-1"><path d="m9 18 6-6-6-6" fill="none" strokeWidth="1.8" /></svg>
</div>`;

const seeAllShopsAfter = `<div id="XNU-1" style={{ alignItems: 'center', gap: 'var(--spacing-2)', paddingBlock: 'var(--spacing-3)', paddingLeft: 'var(--spacing-4)', paddingRight: 'var(--spacing-3)' }}>
  <div id="XNV-1" style={{ fontSize: 'var(--text-label)' }}>See all shops</div>
  <svg width="12" height="20" viewBox="4.8 0 14.4 24" id="10X1-1"><path d="m9 18 6-6-6-6" fill="none" strokeWidth="1.8" /></svg>
</div>`;

const mapPin = `<svg width="20" height="20" viewBox="0 0 24 24"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" strokeWidth="1.8" /><circle cx="12" cy="10" r="3" strokeWidth="1.8" /></svg>`;

const getDirections = (
  padding: string,
) => `<div id="XOR-1" style={{ alignItems: 'center', ${padding} }}>
  ${mapPin}
  <div id="XOS-1" style={{ fontSize: 'var(--text-label)' }}>Get directions</div>
</div>`;

describe("an icon beside a label", () => {
  it("fails the chevron as it was first drawn, and says how to crop it", () => {
    const problems = checkIconButton(seeAllShopsBefore);
    expect(problems.join("\n")).toMatch(/left margin is 6\.75px; a 20px icon needs 2-3px/);
    expect(problems.join("\n")).toMatch(/crop it: width="11" viewBox="5\.4 0 13\.2 24"/);
    expect(problems.join("\n")).toMatch(
      /icon side \(right\) is padded --spacing-4; .* is --spacing-3/,
    );
  });

  it("passes the chevron once its box is cropped and its side padded one step less", () => {
    expect(checkIconButton(seeAllShopsAfter)).toEqual([]);
  });

  it("finds the icon side from the order of the children", () => {
    expect(checkIconButton(getDirections("paddingInline: 'var(--spacing-4)'"))).toEqual([
      "The icon side (left) is padded --spacing-4; one step below the label side's --spacing-4 is --spacing-3.",
    ]);
    expect(
      checkIconButton(
        getDirections("paddingLeft: 'var(--spacing-3)', paddingRight: 'var(--spacing-4)'"),
      ),
    ).toEqual([]);
  });

  it("asks for spacing tokens, not raw px", () => {
    expect(
      checkIconButton(getDirections("paddingLeft: '14px', paddingRight: 'var(--spacing-4)'")),
    ).toEqual(["Both side paddings must be spacing tokens (var(--spacing-N))."]);
  });

  // The crops on the board: each glyph keeps a visible margin of 2 to 3px.
  it.each([
    ["map pin, uncropped", mapPin],
    [
      "chevron down",
      `<svg width="16" height="20" viewBox="2.4 0 19.2 24"><path d="m6 9 6 6 6-6" strokeWidth="1.8" /></svg>`,
    ],
    [
      "chevron up",
      `<svg width="16" height="20" viewBox="2.4 0 19.2 24"><path d="m18 15-6-6-6 6" strokeWidth="1.8" /></svg>`,
    ],
    [
      "arrow up-right",
      `<svg width="15" height="20" viewBox="3 0 18 24"><path d="M7 7h10v10" strokeWidth="1.8" /><path d="M7 17 17 7" strokeWidth="1.8" /></svg>`,
    ],
  ])("%s sits 2 to 3px from both edges of its box", (_name, svg) => {
    const { left, right } = iconMargins(readIcon(svg));
    for (const margin of [left, right]) {
      expect(margin).toBeGreaterThanOrEqual(2);
      expect(margin).toBeLessThanOrEqual(3);
    }
    expect(Math.abs(left - right)).toBeLessThanOrEqual(0.25);
  });

  it("measures a curve and an arc by where they reach, not by their end points", () => {
    // The pin's bulb is two arcs and a curve; its widest point is no end point.
    const pin = readIcon(mapPin);
    expect(pin.ink.min).toBeCloseTo(3.1, 1);
    expect(pin.ink.max).toBeCloseTo(20.9, 1);
  });

  it("crops to whole pixels, centred on the drawing", () => {
    const crop = croppedBox(
      readIcon(
        `<svg width="20" height="20" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" strokeWidth="1.8" /></svg>`,
      ),
    );
    expect(crop).toEqual({ width: 16, viewBox: "2.4 0 19.2 24" });
  });

  it("finds each button with an icon and a label in a card, and only those", () => {
    const iconOnly = `<div id="XNZ-1" style={{ padding: 'var(--spacing-3)' }}>${mapPin}</div>`;
    const card = `<div id="row" style={{ display: 'flex' }}>
      <div id="slot-1" style={{ display: 'flex' }}>${seeAllShopsBefore}</div>
      <div id="slot-2" style={{ display: 'flex' }}>${seeAllShopsAfter}</div>
      <div id="slot-3" style={{ display: 'flex' }}>${iconOnly}</div>
    </div>`;
    const buttons = iconButtonsIn(card);
    expect(buttons.map((button) => button.id)).toEqual(["XOM-1", "XNU-1"]);
    expect(buttons.map((button) => checkIconButton(button.jsx).length > 0)).toEqual([true, false]);
  });

  // The audit of Nov 19, 2026 found these three on the Button boards.
  it("skips an icon whose sibling is a tap-area outline, not a label", () => {
    const smallSearch = `<div id="XQU-1" style={{ padding: 'var(--spacing-2)', position: 'relative' }}>
      <svg width="20" height="20" viewBox="0 0 24 24" id="XQV-1"><path d="m21 21-4.34-4.34" strokeWidth="1.8" /><circle cx="11" cy="11" r="8" strokeWidth="1.8" /></svg>
      <div id="XRM-1" style={{ borderStyle: 'dashed', height: '44px', position: 'absolute', width: '44px' }} />
    </div>`;
    expect(iconButtonsIn(smallSearch)).toEqual([]);
    // With a label as well, the outline doesn't stop it counting as a button.
    const smallDirections = smallSearch.replace(
      '<div id="XRM-1"',
      `<div id="label" style={{ fontSize: 'var(--text-label)' }}>Get directions</div><div id="XRM-1"`,
    );
    expect(iconButtonsIn(smallDirections).map((button) => button.id)).toEqual(["XQU-1"]);
  });

  it("measures an icon at the size its style sets, not its attributes", () => {
    const pin = readIcon(
      mapPin.replace(
        'width="20" height="20"',
        `width="24" height="24" style={{ height: '20px', width: '20px' }}`,
      ),
    );
    expect(pin.widthPx).toBe(20);
    expect(iconMargins(pin).left).toBeCloseTo(2.58, 2);
  });

  it("counts the spare width of a box wider than its drawing's viewBox", () => {
    // A cropped viewBox in an uncropped 20px box: the drawing keeps its shape and
    // sits centred, so the empty space comes back on both sides.
    const { left, right } = iconMargins(
      readIcon(
        `<svg width="20" height="20" viewBox="4.8 0 14.4 24"><path d="m9 18 6-6-6-6" strokeWidth="1.8" /></svg>`,
      ),
    );
    expect(left).toBeCloseTo(6.75, 2);
    expect(right).toBeCloseTo(6.75, 2);
  });
});
