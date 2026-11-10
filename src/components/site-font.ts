import { Bricolage_Grotesque } from "next/font/google";

// The site's font: Bricolage Grotesque at 95% width (Ronny, Nov 9, 2026;
// DESIGN.md § Systems, Type). The width axis carries the 95%; the optical-size
// axis gives small text the shapes drawn for small text.
//
// So far only the design pages (/preview, /prototypes) use it, and they load
// in development only, so a production build doesn't fetch it yet. With both
// axes the Latin file is about 128 KB; trim that before the live site loads it.
const bricolage = Bricolage_Grotesque({ subsets: ["latin"], axes: ["opsz", "wdth"] });

/** Spread into the `style` of the element that holds site text. */
export const siteFont = { fontFamily: bricolage.style.fontFamily, fontStretch: "95%" } as const;
