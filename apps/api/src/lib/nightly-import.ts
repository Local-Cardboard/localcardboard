import { connectForImport } from "@/db/import-client";
import { peakMemoryMb, type ImportFlags } from "@/db/import-run";
import { publishImports } from "@/db/publish-search";
import type { ImportDb } from "@/db/staging";
import { errorMessage } from "@/lib/error-message";
import {
  createHttpClient,
  createScryfallRateLimitState,
  type HttpClient,
  type ScryfallRateLimitState,
} from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import {
  checkPrices,
  importPrices,
  type PriceCheckReport,
  type PriceImportOutcome,
} from "@/lib/mtgjson/import";
import {
  checkScryfall,
  importScryfall,
  type CheckReport,
  type ScryfallOutcome,
} from "@/lib/scryfall/import";
import { checkRulings, importRulings, type RulingOutcome } from "@/lib/scryfall/rulings";
import { importSetSymbols, type SetSymbolOutcome } from "@/lib/scryfall/set-symbols";
import { TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import {
  checkTags,
  importTagFiles,
  type TagCheckReport,
  type TagFileOutcome,
} from "@/lib/scryfall/tag-import";
import { TAG_FILES } from "@/lib/scryfall/tags";

type RulingCheckReport = Awaited<ReturnType<typeof checkRulings>>;
type PublishResult = NonNullable<Awaited<ReturnType<typeof publishImports>>>;

export interface NightlyImportDeps {
  connect?: () => ImportDb;
  createScryfallClient?: (rateLimit: ScryfallRateLimitState) => HttpClient;
  createMtgjsonClient?: () => HttpClient;
  createSetSymbolsClient?: (rateLimit: ScryfallRateLimitState) => HttpClient;
  importScryfall?: typeof importScryfall;
  importTagFiles?: typeof importTagFiles;
  importRulings?: typeof importRulings;
  importPrices?: typeof importPrices;
  importSetSymbols?: typeof importSetSymbols;
  publishImports?: typeof publishImports;
  now?: () => number;
}

export interface NightlyImportOptions extends ImportFlags {
  publish?: boolean;
  deps?: NightlyImportDeps;
}

interface TimedRun<T> {
  durationMs: number;
  outcome: T;
}

type PublishRunResult =
  | { status: "skipped"; durationMs: number; reason: string }
  | { status: "succeeded"; durationMs: number; result: PublishResult }
  | { status: "failed"; durationMs: number; error: string };

export interface NightlyImportResult {
  ok: boolean;
  elapsedMs: number;
  peakMemoryMb: number;
  scryfall: TimedRun<ScryfallOutcome>;
  tags: TimedRun<Record<TagKind, TagFileOutcome>>;
  rulings: TimedRun<RulingOutcome>;
  prices: TimedRun<PriceImportOutcome>;
  setSymbols: TimedRun<SetSymbolOutcome>;
  publish?: PublishRunResult;
  failures: string[];
}

export interface NightlyCheckDeps {
  createScryfallClient?: () => HttpClient;
  createMtgjsonClient?: () => HttpClient;
  checkScryfall?: typeof checkScryfall;
  checkTags?: typeof checkTags;
  checkRulings?: typeof checkRulings;
  checkPrices?: typeof checkPrices;
  now?: () => number;
}

type TimedCheck<T> =
  | { status: "ok"; durationMs: number; report: T }
  | { status: "failed"; durationMs: number; error: string };

export interface NightlyCheckResult {
  ok: boolean;
  elapsedMs: number;
  peakMemoryMb: number;
  scryfall: TimedCheck<CheckReport>;
  tags: TimedCheck<TagCheckReport>;
  rulings: TimedCheck<RulingCheckReport>;
  prices: TimedCheck<PriceCheckReport>;
  failures: string[];
}

function unexpectedFailure(error: unknown) {
  return {
    status: "failed" as const,
    error: errorMessage(error),
    counts: { peakMemoryMb: peakMemoryMb() },
  };
}

function unexpectedTagFailure(error: unknown): Record<TagKind, TagFileOutcome> {
  const failed = unexpectedFailure(error);
  return { function: failed, art: failed };
}

async function timedLane<T>(
  now: () => number,
  work: () => Promise<T>,
  onThrow: (error: unknown) => T,
): Promise<TimedRun<T>> {
  const start = now();
  try {
    const outcome = await work();
    return { durationMs: Math.max(0, Math.round(now() - start)), outcome };
  } catch (error) {
    return { durationMs: Math.max(0, Math.round(now() - start)), outcome: onThrow(error) };
  }
}

async function timedCheck<T>(now: () => number, work: () => Promise<T>): Promise<TimedCheck<T>> {
  const start = now();
  try {
    const report = await work();
    return { status: "ok", durationMs: Math.max(0, Math.round(now() - start)), report };
  } catch (error) {
    return {
      status: "failed",
      durationMs: Math.max(0, Math.round(now() - start)),
      error: errorMessage(error),
    };
  }
}

/**
 * Runs all five nightly catalog importers in a single process using a two-wave DAG:
 * - Wave 1 (concurrent): scryfall, tags (function + art), rulings.
 * - Wave 2 (concurrent, launched immediately when scryfall settles): prices, set-symbols.
 *
 * Each lane gets its own `connectForImport()` handle so `runImport` never serializes concurrent
 * lanes on a shared handle. MTGJSON uses a dedicated `HttpClient` so a Scryfall 429 lockout
 * never aborts price imports, and set-symbols uses the Scryfall-only 20s-timeout client.
 */
export async function runNightlyImports(
  options: NightlyImportOptions = {},
): Promise<NightlyImportResult> {
  const { force = false, allowMissing = false, publish = false, deps = {} } = options;
  const connect = deps.connect ?? connectForImport;
  const createScryfallClient =
    deps.createScryfallClient ??
    ((rateLimit) => createHttpClient({ scryfallRateLimit: rateLimit }));
  const createMtgjsonClient = deps.createMtgjsonClient ?? (() => createHttpClient());
  const createSetSymbolsClient =
    deps.createSetSymbolsClient ??
    ((rateLimit) =>
      createHttpClient({
        allowUrl: isScryfall,
        scryfallTimeoutMs: 20_000,
        scryfallRateLimit: rateLimit,
      }));
  const runScryfall = deps.importScryfall ?? importScryfall;
  const runTags = deps.importTagFiles ?? importTagFiles;
  const runRulings = deps.importRulings ?? importRulings;
  const runPrices = deps.importPrices ?? importPrices;
  const runSetSymbols = deps.importSetSymbols ?? importSetSymbols;
  const runPublish = deps.publishImports ?? publishImports;
  const now = deps.now ?? (() => performance.now());

  const startedAt = now();
  const flags: ImportFlags = { force, allowMissing };

  // Share Scryfall's 429 lockout state across scryfallClient and setSymbolsClient while keeping
  // setSymbolsClient's Scryfall-only host check and 20s timeout, and keeping mtgjsonClient isolated.
  const scryfallRateLimit = createScryfallRateLimitState();
  const scryfallClient = createScryfallClient(scryfallRateLimit);
  const mtgjsonClient = createMtgjsonClient();
  const setSymbolsClient = createSetSymbolsClient(scryfallRateLimit);

  // Wave 1: concurrent on independent ImportDb handles.
  const scryfallPromise = timedLane(
    now,
    () => runScryfall({ db: connect(), client: scryfallClient, ...flags }),
    unexpectedFailure,
  );
  const tagsPromise = timedLane(
    now,
    () => runTags({ db: connect(), client: scryfallClient, ...flags }),
    unexpectedTagFailure,
  );
  const rulingsPromise = timedLane(
    now,
    () => runRulings({ db: connect(), client: scryfallClient, ...flags }),
    unexpectedFailure,
  );

  // Wave 2: launched immediately when scryfall settles (even if it failed), concurrently.
  const pricesPromise = scryfallPromise.then(() =>
    timedLane(
      now,
      () => runPrices({ db: connect(), client: mtgjsonClient, ...flags }),
      unexpectedFailure,
    ),
  );
  const setSymbolsPromise = scryfallPromise.then(() =>
    timedLane(
      now,
      () => runSetSymbols({ db: connect(), client: setSymbolsClient, force }),
      unexpectedFailure,
    ),
  );

  // Optional single search publication once all search-affecting sources settle.
  const publishPromise: Promise<PublishRunResult | undefined> = publish
    ? Promise.all([scryfallPromise, pricesPromise, tagsPromise]).then(
        async ([scryfall, prices, tags]) => {
          // Scryfall's saveUnchanged can still update sets/types and bump search_publication.
          const searchCommitted =
            scryfall.outcome.status !== "failed" ||
            prices.outcome.status === "succeeded" ||
            tags.outcome.function.status === "succeeded" ||
            tags.outcome.art.status === "succeeded";
          if (!searchCommitted) {
            return {
              status: "skipped",
              durationMs: 0,
              reason: "no search source committed",
            } satisfies PublishRunResult;
          }
          const publishStart = now();
          try {
            const result = await runPublish(undefined, { allowFull: true });
            const durationMs = Math.max(0, Math.round(now() - publishStart));
            if (result === undefined) {
              return {
                status: "skipped",
                durationMs,
                reason: "search daemon is not configured",
              } satisfies PublishRunResult;
            }
            return {
              status: "succeeded",
              durationMs,
              result,
            } satisfies PublishRunResult;
          } catch (error) {
            return {
              status: "failed",
              durationMs: Math.max(0, Math.round(now() - publishStart)),
              error: errorMessage(error),
            } satisfies PublishRunResult;
          }
        },
      )
    : Promise.resolve(undefined);

  const [scryfall, tags, rulings, prices, setSymbols, publishResult] = await Promise.all([
    scryfallPromise,
    tagsPromise,
    rulingsPromise,
    pricesPromise,
    setSymbolsPromise,
    publishPromise,
  ]);

  const failures: string[] = [];
  if (scryfall.outcome.status === "failed") {
    failures.push(`scryfall: ${scryfall.outcome.error}`);
  }
  for (const kind of TAG_KINDS) {
    const outcome = tags.outcome[kind];
    if (outcome.status === "failed") {
      failures.push(`${TAG_FILES[kind].name}: ${outcome.error}`);
    }
  }
  if (rulings.outcome.status === "failed") {
    failures.push(`rulings: ${rulings.outcome.error}`);
  }
  if (prices.outcome.status === "failed") {
    failures.push(`prices: ${prices.outcome.error}`);
  }
  if (setSymbols.outcome.status === "failed") {
    failures.push(`set-symbols: ${setSymbols.outcome.error}`);
  } else if (
    "problems" in setSymbols.outcome.counts &&
    setSymbols.outcome.counts.problems.length > 0
  ) {
    const { problems, notAsked } = setSymbols.outcome.counts;
    failures.push(`set-symbols: ${problems.length} symbols not read, ${notAsked} not asked for`);
  }
  if (publishResult?.status === "failed") {
    failures.push(`publish: ${publishResult.error}`);
  }

  return {
    ok: failures.length === 0,
    elapsedMs: Math.max(0, Math.round(now() - startedAt)),
    peakMemoryMb: peakMemoryMb(),
    scryfall,
    tags,
    rulings,
    prices,
    setSymbols,
    ...(publishResult ? { publish: publishResult } : {}),
    failures,
  };
}

/**
 * Fetches and validates all nightly remote sources without touching the database.
 * Set symbols are omitted because they depend on which sets are stored in Postgres.
 */
export async function checkNightlyImports(
  deps: NightlyCheckDeps = {},
): Promise<NightlyCheckResult> {
  const createScryfallClient = deps.createScryfallClient ?? (() => createHttpClient());
  const createMtgjsonClient = deps.createMtgjsonClient ?? (() => createHttpClient());
  const runCheckScryfall = deps.checkScryfall ?? checkScryfall;
  const runCheckTags = deps.checkTags ?? checkTags;
  const runCheckRulings = deps.checkRulings ?? checkRulings;
  const runCheckPrices = deps.checkPrices ?? checkPrices;
  const now = deps.now ?? (() => performance.now());

  const startedAt = now();
  const scryfallClient = createScryfallClient();
  const mtgjsonClient = createMtgjsonClient();

  const [scryfall, tags, rulings, prices] = await Promise.all([
    timedCheck(now, () => runCheckScryfall(scryfallClient)),
    timedCheck(now, () => runCheckTags(scryfallClient)),
    timedCheck(now, () => runCheckRulings(scryfallClient)),
    timedCheck(now, () => runCheckPrices(mtgjsonClient)),
  ]);

  const failures: string[] = [];
  if (scryfall.status === "failed") failures.push(`scryfall: ${scryfall.error}`);
  if (tags.status === "failed") failures.push(`tags: ${tags.error}`);
  if (rulings.status === "failed") failures.push(`rulings: ${rulings.error}`);
  if (prices.status === "failed") failures.push(`prices: ${prices.error}`);

  return {
    ok: failures.length === 0,
    elapsedMs: Math.max(0, Math.round(now() - startedAt)),
    peakMemoryMb: peakMemoryMb(),
    scryfall,
    tags,
    rulings,
    prices,
    failures,
  };
}
