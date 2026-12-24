import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isCrawler } from "@/lib/crawler";
import { runs } from "./runs";

const inAnyCapitals = (text: string) =>
  fc
    .array(fc.boolean(), { minLength: text.length, maxLength: text.length })
    .map((upper) =>
      Array.from(text, (letter, n) =>
        upper[n] ? letter.toUpperCase() : letter.toLowerCase(),
      ).join(""),
    );
const version = fc.tuple(fc.nat(200), fc.nat(99)).map(([major, minor]) => `${major}.${minor}`);

// Browsers as they name themselves, with a place for the phone's model or a crawler's name.
const BROWSERS: ((name: string) => string)[] = [
  (name) =>
    `Mozilla/5.0 (Linux; Android 11; ${name} Build/RP1A.200720.011; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/494.0.0.55.73;]`,
  (name) =>
    `Mozilla/5.0 (Linux; Android 14; ${name}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36`,
  (name) =>
    `Mozilla/5.0 (Linux; Android 13; wv) AppleWebKit/537.36 Mobile Safari/537.36 Instagram 390.0.0.43.81 Android (33/13; 480dpi; ${name}; mt6771; en_US)`,
  (name) => `Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0 ${name}`,
];
const browser = fc.constantFrom(...BROWSERS);

describe("a player's browser", () => {
  // Cubot is a phone brand. The rest are words with "bot" before another letter.
  const model = fc.oneof(
    fc
      .tuple(
        inAnyCapitals("cubot"),
        fc.constantFrom(" ", "_", "/", "-", ""),
        fc.constantFrom("X30", "Note 20", "KingKong 7", "7", "C30", ""),
      )
      .map((parts) => parts.join("").trim()),
    fc
      .constantFrom("Botticelli", "Abbott", "Robotic", "botany", "turbotab", "SM-S921U")
      .chain((word) => fc.oneof(fc.constant(word), inAnyCapitals(word)))
      .chain((word) => fc.integer({ min: 1, max: 99 }).map((n) => `${word} ${n}`)),
  );

  // (#945)
  it('is no crawler on a Cubot phone, or for a word that goes on after "bot"', () => {
    fc.assert(
      fc.property(browser, model, (as, model) => {
        expect(isCrawler(as(model)), model).toBe(false);
      }),
      { ...runs(500), examples: [[BROWSERS[0]!, "CUBOT X30"]] },
    );
  });
});

describe("a crawler or a script", () => {
  // As each names itself. The first ones end in "bot", the rest don't.
  const NAMES = [
    ...["Googlebot", "bingbot", "PetalBot", "Slackbot-LinkExpanding", "Discordbot", "GPTBot"],
    ...["GoogleOther", "GoogleOther-Image", "Google-InspectionTool", "Mediapartners-Google"],
    ...["Perplexity-User", "curl", "python-requests", "HeadlessChrome", "Baiduspider"],
    ...["Yahoo! Slurp", "facebookexternalhit", "WhatsApp", "SkypeUriPreview", "Bluesky Cardyb"],
    ...["Mastodon", "Embedly", "Iframely", "Barkrowler/0.9; +https://babbar.tech/crawler"],
  ];
  const alone = (name: string) => name;
  const compatible = (name: string) =>
    `Mozilla/5.0 (compatible; ${name}; +https://example.com/about)`;

  // (#945) Each is tried in every place, so the runs vary only the capitals and version.
  it("is a crawler by its name, in any capitals, with any version, alone or in a browser's text", () => {
    fc.assert(
      fc.property(
        fc.tuple(...NAMES.map(inAnyCapitals)),
        fc.option(version, { nil: "" }),
        fc.constantFrom("/", " ", ";"),
        (names, version, mark) => {
          for (const name of names)
            for (const as of [alone, compatible, ...BROWSERS]) {
              const userAgent = as(version ? `${name}${mark}${version}` : name);
              expect(isCrawler(userAgent), userAgent).toBe(true);
            }
        },
      ),
      { ...runs(30), examples: [[NAMES, "2.1", "/"]] },
    );
  });

  it("is one too when it gives no name at all", () => {
    fc.assert(
      fc.property(
        fc.option(fc.string({ unit: fc.constantFrom(" ", "\t"), maxLength: 5 })),
        (blank) => {
          expect(isCrawler(blank)).toBe(true);
        },
      ),
      runs(20),
    );
  });
});
