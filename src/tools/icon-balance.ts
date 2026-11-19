// Checks that a button's icon looks evenly spaced beside its label (DESIGN.md,
// "Icons"): the icon's box is cropped to its drawing, and the icon side is padded
// one spacing step less than the label side. Give it Paper's get_jsx of the button
// itself, the element whose children are the icon and the label:
//   npm run icon:balance -- button.jsx
//   ... | npm run icon:balance
// It prints what is wrong, with the crop to use, and exits 1; or prints "balanced".
import { readFileSync } from "node:fs";
import { checkIconButton } from "../lib/icons/optical-balance";

const path = process.argv[2];
const jsx = readFileSync(path ?? 0, "utf8");
const problems = checkIconButton(jsx);
if (problems.length === 0) {
  console.log("balanced");
} else {
  for (const problem of problems) console.log(problem);
  process.exitCode = 1;
}
