// A crawler names itself in its User-Agent. A word that ends in "bot" or "bots" names
// one, as in "Googlebot/2.1", "PetalBot;" or "/robots". "bot" inside a word does not.
// Cubot is a phone brand: an Android in-app browser sends the model, such as "CUBOT X30".
const CRAWLER = new RegExp(
  [
    String.raw`(?<!cu)bots?(?![a-z])`,
    "crawl",
    "spider",
    "slurp",
    "preview",
    "facebookexternalhit",
    "whatsapp",
    "cardyb",
    "mastodon",
    "embedly",
    "iframely",
    "googleother",
    "google-inspectiontool",
    "mediapartners-google",
    "perplexity-user",
    // Scripts and headless browsers. No player browses with one.
    String.raw`\bcurl\b`,
    "python-requests",
    "headlesschrome",
  ].join("|"),
  "i",
);

export function isCrawler(userAgent: string | null): boolean {
  return !userAgent?.trim() || CRAWLER.test(userAgent);
}
