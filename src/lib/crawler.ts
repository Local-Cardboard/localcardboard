const CRAWLER =
  /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|cardyb|mastodon|embedly|iframely/i;

export function isCrawler(userAgent: string | null): boolean {
  return !userAgent?.trim() || CRAWLER.test(userAgent);
}
