// For the browser checks (check.mjs, check-r4.mjs): Playwright's WebKit on this server can't load
// HTTPS images, so its Scryfall image requests are fetched here and handed back to it. They go
// through createHttpClient like every Scryfall request, and one at a time: the client waits out a
// 429 only in the request that got it, so a queue makes every later image wait with it, and a
// second 429 stops the run's requests. Each image is fetched once.

import type { Route } from "playwright-core";
import { createHttpClient } from "@/lib/http-client";

const http = createHttpClient();
const images = new Map<string, Promise<Buffer>>();
let queue: Promise<unknown> = Promise.resolve();

export async function fulfilFromScryfall(route: Route): Promise<void> {
  const url = route.request().url();
  let body = images.get(url);
  if (!body) {
    body = queue.then(() => http.getBytes(url, "image/*"));
    queue = body.catch(() => undefined);
    images.set(url, body);
  }
  const contentType = new URL(url).pathname.endsWith(".png") ? "image/png" : "image/jpeg";
  await route.fulfill({ status: 200, contentType, body: await body });
}
