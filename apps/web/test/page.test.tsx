import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import Home from "../app/page";

it("shows the listed price in dollars and distinguishes an unknown price from free", () => {
  const html = renderToStaticMarkup(<Home />);
  expect(html).toContain("Lantern Games — $1.50");
  expect(html).toContain("Spire Cards — Price unknown");
});
