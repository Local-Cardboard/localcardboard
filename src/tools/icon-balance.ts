// Checks that a button's icon looks evenly spaced beside its label (DESIGN.md,
// "Icons"): the icon's box is cropped to its drawing, and the icon side is padded
// one spacing step less than the label side. Give it Paper's get_jsx of one button
// (the element whose children are the icon and the label), or with --all of a card
// or board, to check every button in it with an icon and a label:
//   npm run icon:balance -- button.jsx
//   npm run icon:balance -- --all card.jsx
//   ... | npm run icon:balance
// It prints each button's node id and what is wrong, with the crop to use, and
// exits 1; or "balanced". --all also prints how many buttons it checked.
import { readFileSync } from "node:fs";
import { checkIconButton, iconButtonsIn } from "../lib/icons/optical-balance";

const args = process.argv.slice(2);
const all = args.includes("--all");
const path = args.find((arg) => arg !== "--all");
const jsx = readFileSync(path ?? 0, "utf8");
const buttons = all ? iconButtonsIn(jsx) : [{ id: "", jsx }];
let failed = 0;
for (const button of buttons) {
  const problems = checkIconButton(button.jsx);
  if (problems.length > 0) failed++;
  for (const problem of problems) console.log(button.id ? `${button.id}: ${problem}` : problem);
}
if (all) console.log(`${buttons.length} buttons with an icon and a label, ${failed} not balanced.`);
else if (failed === 0) console.log("balanced");
if (failed > 0) process.exitCode = 1;
