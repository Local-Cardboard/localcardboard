import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

// Holds one <slug>.jsonl of alerts and recoveries per shop. systemd creates it (deploy/live).
export const STOCK_ALERT_DIRECTORY = "/var/lib/lcb-stock";

// Why a part of a shop's alert files can't be used. Never quotes the file, only says where to look.
export class StockHistoryError extends Error {}
type Trouble = "invalid" | "no-identity" | "ambiguous";
const TROUBLES: Record<Trouble, string> = {
  invalid: "is not a valid record",
  "no-identity": "has a time that leaves no ID for it",
  ambiguous: "can't be told from other records of an older version",
};

const eventName = z.enum(["alert", "recovery"]);
const name = z.string().min(1);
// Date.parse and toISOString agree on it, so it can be compared as text.
const canonicalTime = z
  .string()
  .refine((text) => isoOf(Date.parse(text)) === text, "not a canonical time");

// A record as it was when a tool of this version first saw the ones without an ID.
const legacyRow = z.strictObject({
  event: eventName,
  source: z.string(),
  checkedAt: canonicalTime,
  due: z.iso.date(),
  issue: z.string().nullable(),
  // Absent if the record had none, and `name` is then the one it goes by.
  id: name.optional(),
  closes: name.optional(),
  slot: z.int(),
  name,
});
type LegacyRow = z.infer<typeof legacyRow>;

// The oldest version gave a record no ID. It goes by its time, or by the first free millisecond
// after that if earlier records have it, so once a person deletes one of those the file no longer
// says what the others go by. This keeps it: every record up to the last one without an ID.
const legacyBasis = z
  .strictObject({
    version: z.literal(1),
    rows: z.array(legacyRow).min(1),
    // In a recovery of one of these alerts, which one it closes.
    opening: z.int().nonnegative().optional(),
  })
  .refine(({ rows }) => isBasis(rows));

const stockAlertRecord = z
  .object({
    // Random, because a time can come twice when the clock is set back. An older version wrote none.
    id: name.optional(),
    event: eventName,
    source: z.string(),
    checkedAt: z.coerce.date(),
    due: z.iso.date(),
    issue: z.string().nullable(),
    // The ID of the one alert that a recovery closes. An older version wrote none.
    closes: name.optional(),
    legacyBasis: legacyBasis.optional(),
    // Across a damaged line the old IDs are provisional. Use these rows only if
    // deleting closed pairs left an exact suffix ending at this recovery's alert.
    legacyPairs: z.array(legacyRow).min(3).refine(isBasis).refine(endsWithOpenAlert).optional(),
    // For an earlier version, if the server goes back to it: an alert again, right before its recovery,
    // or a recovery of an alert that only that version may have left open.
    copy: z.literal(true).optional(),
  })
  .refine(({ event, closes }) => event === "recovery" || closes === undefined)
  .refine(({ event, id, closes, copy }) => !copy || (id && (event === "alert" || closes)))
  .refine(
    ({ source, closes, legacyPairs }) =>
      !legacyPairs || (legacyPairs.at(-1)?.name === closes && legacyPairs[0]?.source === source),
  )
  .refine(({ source, closes, legacyBasis: basis }) => {
    if (!basis) return true;
    const named = basis.rows.findIndex((row) => row.id === undefined && row.name === closes);
    const opened = basis.rows[named];
    if (!opened) return basis.opening === undefined;
    return basis.opening === named && opened.event === "alert" && opened.source === source;
  });
type StoredRecord = z.infer<typeof stockAlertRecord>;

// <slug>.sent.json, which only the sender writes.
export const stockAlertProgress = z.object({
  // The ID of every record the receiver accepted.
  sent: z.array(z.string()).optional(),
  // How many leading receipts predate the sender's saved identities.
  unboundCount: z.int().nonnegative().optional(),
  // The checkedAt of the last one. An older version kept only this, and still reads it if the
  // server goes back to that version.
  sentThrough: z.coerce.date().nullable(),
  triedAt: z.coerce.date().nullable(),
  failures: z.int(),
  legacyBasis: legacyBasis.refine(({ opening }) => opening === undefined).optional(),
});
export type StockAlertProgress = z.infer<typeof stockAlertProgress>;

// A rollback sender discards the basis every time it writes. Saving one again
// on the next delivery cannot establish which old records its receipts covered.
export function unboundReceipts(progress: StockAlertProgress) {
  const sent = progress.sent ?? [];
  return progress.legacyBasis ? sent.slice(0, progress.unboundCount ?? 0) : sent;
}

export interface StockAlert extends StoredRecord {
  id: string;
  time: number;
  older: boolean;
}

// A time that no earlier record has, from the record's own on.
function freeSlot(taken: Set<number>, checkedAt: number) {
  let slot = checkedAt;
  while (taken.has(slot)) slot++;
  return slot;
}

// Undefined past the last time that a date can have.
function isoOf(time: number) {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function isBasis(rows: LegacyRow[]) {
  const taken = new Set<number>();
  for (const { event, id, checkedAt, closes, ...row } of rows) {
    const slot = freeSlot(taken, Date.parse(checkedAt));
    taken.add(slot);
    if (row.slot !== slot || row.name !== (id ?? isoOf(slot))) return false;
    if (event === "alert" && closes !== undefined) return false;
  }
  // Two records can share an ID of their own, but one without an ID is known by its name alone.
  const count = (name: string) => rows.filter((row) => row.name === name).length;
  const names = new Set(rows.map((row) => row.name));
  const shared = names.size === rows.length ? [] : rows.filter((row) => count(row.name) > 1);
  return rows.at(-1)?.id === undefined && shared.every((row) => row.id !== undefined);
}

// What a record says, apart from the ID that it goes by if it has none.
const factsOf = ({ event, source, checkedAt, due, issue, id, closes }: StoredRecord | LegacyRow) =>
  JSON.stringify([
    ...[event, source, new Date(checkedAt).toISOString(), due, issue],
    ...[id ?? null, closes ?? null],
  ]);

// The longest of them, and how it begins in each other one too, up to a record without an ID. They
// agree if each other one is only a beginning of it.
function longestBasis(bases: LegacyRow[][]) {
  const longest = bases.toSorted((a, b) => b.length - a.length)[0];
  const facts = longest?.map(factsOf) ?? [];
  const differs = bases.map((rows) => rows.findIndex((row, n) => factsOf(row) !== facts[n]));
  const ends = differs.filter((n) => n >= 0);
  const same = longest?.slice(0, Math.min(...ends, facts.length)) ?? [];
  const shared = same.slice(0, same.findLastIndex((row) => row.id === undefined) + 1);
  return { rows: longest, agree: ends.length === 0, shared };
}

// Complete alert/recovery pairs from one shop followed by its last, still open alert.
function endsWithOpenAlert(basis: LegacyRow[]) {
  return (
    basis.length % 2 === 1 &&
    basis.every(
      ({ event, source, closes }, n) =>
        event === (n % 2 ? "recovery" : "alert") &&
        source === basis[0]!.source &&
        closes === undefined,
    )
  );
}

// Finds the records of `basis` that a file still has, in order. Returns each one's place, or
// undefined for one that could be any of several or isn't there. Copies with an ID of their own go
// by it wherever they were.
function placesIn(basis: LegacyRow[], left: StoredRecord[]) {
  const known = basis.map(factsOf);
  const wanted = left.map(factsOf);
  const first: number[] = [];
  for (const facts of wanted) {
    const place = known.indexOf(facts, (first.at(-1) ?? -1) + 1);
    if (place < 0) break;
    first.push(place);
  }
  const last: number[] = [];
  for (let n = first.length - 1, end = known.length; n >= 0; n--)
    last[n] = end = known.lastIndexOf(wanted[n]!, end - 1);

  // An older version recorded an alert and its recovery by turns, so copies of one incident at one
  // time can't be told apart. If just the end is left, up to the alert that is still open, then the
  // closed ones before it were deleted: the open one is the one that someone still has to hear of.
  const from = known.length - wanted.length;
  if (
    endsWithOpenAlert(basis) &&
    from % 2 === 0 &&
    wanted.every((facts, n) => facts === known[from + n])
  )
    return wanted.map((_, n) => from + n);
  return wanted.map((_, n) =>
    first[n] === last[n] || left[n]!.id !== undefined ? first[n] : undefined,
  );
}

interface Line {
  number: number;
  stored?: StoredRecord;
  // What the record goes by, or why it can't be used.
  known?: { id: string; time: number };
  trouble?: Trouble;
  // The earlier sender counts all the surviving records, including copies.
  rollbackId?: string;
  rollbackTime?: number;
}

// A repaired line can change every later ID. Only use the recovery's evidence
// when the surviving records match a whole tail ending in its open alert.
function repairedTail(lines: Line[]) {
  for (const [index, line] of lines.entries()) {
    const rows = line.stored?.legacyPairs;
    if (!rows) continue;
    const before = lines.slice(0, index);
    const count = before.findLastIndex(({ stored }) => stored && !stored.id) + 1;
    // Damage after the opening cannot change its ID. It still stops the sender.
    if (before.slice(0, count).some(({ stored }) => !stored)) continue;
    const removed = rows.length - count;
    if (!count || removed <= 0 || removed % 2 !== 0) continue;
    const left = before.slice(0, count).map(({ stored }) => factsOf(stored!));
    const known = rows.map(factsOf);
    if (!left.every((facts, n) => facts === known[removed + n])) continue;

    // Only the final alert is pinned to the end. Match closed pairs together
    // from the start so deleting a later identical pair cannot replay an
    // earlier one. The verified tail guarantees a match by removed + i.
    const matched: LegacyRow[] = [];
    let at = 0;
    for (let i = 0; i < count - 1; i += 2) {
      while (at < removed + i && (known[at] !== left[i] || known[at + 1] !== left[i + 1])) at += 2;
      matched.push(rows[at]!, rows[at + 1]!);
      at += 2;
    }
    matched.push(rows.at(-1)!);
    return { rows, matched };
  }
}

function readLines(history: Buffer) {
  // A replacement character in an otherwise valid JSON string could change an alert's ID.
  // Decode each line separately so a damaged one cannot hide later deliveries.
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const lines: Line[] = [];
  const taken = new Set<number>();
  let start = 0;
  for (let number = 1; start < history.length; number++) {
    const newline = history.indexOf(0x0a, start);
    const end = newline < 0 ? history.length : newline;
    const bytes = history.subarray(start, end);
    start = end + 1;
    const line: Line = { number };
    try {
      const text = utf8.decode(bytes);
      if (!text.trim()) continue;
      line.stored = stockAlertRecord.parse(JSON.parse(text));
      const time = freeSlot(taken, line.stored.checkedAt.getTime());
      taken.add(time);
      line.rollbackTime = time;
      line.rollbackId = line.stored.id ?? isoOf(time);
    } catch {
      line.trouble = "invalid";
    }
    lines.push(line);
  }
  return lines;
}

type Named = StoredRecord & { id: string };
const uidOf = (source: string, id: string) => JSON.stringify([source, id]);

// What an earlier version makes of a file, copies included. It closes the last alert before each
// recovery, whichever one that names, and it names a record without an ID by those that are left.
// Returns its alerts by ID, the one it closes with each recovery, and the one it closes next.
function readAsEarlier(lines: Line[]) {
  const alerts = new Map<string, Named>();
  const closes = new Map<Line, string>();
  let last: string | undefined;
  let stopped = false;
  for (const line of lines) {
    const { stored, rollbackId: id } = line;
    // It stops here until someone repairs the line, which can turn out to be an alert.
    if (!stored || id === undefined) stopped = true;
    else if (stored.event === "alert") {
      stopped = false;
      last = uidOf(stored.source, id);
      alerts.set(last, { ...stored, id });
      // It may have sent a record of that name before, so one without an ID closes nothing for sure.
    } else if (last && id === (stored.id ?? line.known?.id)) closes.set(line, last);
  }
  return { alerts, closes, last: stopped ? undefined : last };
}

// Gives each record the ID it goes by if nobody deleted one of those before it.
function countThrough(readable: Line[], taken = new Set<number>()) {
  for (const line of readable) {
    const time = freeSlot(taken, line.stored!.checkedAt.getTime());
    const id = line.stored!.id ?? isoOf(time);
    if (id === undefined) line.trouble = "no-identity";
    else {
      line.known = { id, time };
      taken.add(time);
    }
  }
}

// The lines that can be records of `basis`, with their places there. A new one can only come after
// them.
function linesLeft(readable: Line[], basis: LegacyRow[]) {
  const names = new Set(basis.map((row) => row.id));
  const isOld = ({ stored }: Line) => stored!.id === undefined || names.has(stored!.id);
  const firstNew = readable.findIndex((line) => !isOld(line));
  const left = firstNew < 0 ? readable : readable.slice(0, firstNew);
  const places = placesIn(
    basis,
    left.map(({ stored }) => stored!),
  );
  return { isOld, left, places };
}

function goBy(line: Line, row: LegacyRow | undefined) {
  if (row) line.known = { id: row.name, time: row.slot };
}

// Gives each record of `basis` that is left the ID it had there.
function findAgain(readable: Line[], basis: LegacyRow[]) {
  const { isOld, left, places } = linesLeft(readable, basis);
  for (const [n, line] of left.entries()) goBy(line, basis[places[n] ?? -1]);
  const added = readable.slice(left.length);
  countThrough(
    added.filter((line) => !isOld(line)),
    new Set(basis.map((row) => row.slot)),
  );
  for (const line of readable) if (!line.known) line.trouble ??= "ambiguous";
}

// If two bases disagree, only what comes before that is certain: a record that has the same place
// there by each of them. Any other without an ID goes by none.
function findShared(readable: Line[], bases: LegacyRow[][], shared: LegacyRow[]) {
  const [one, ...others] = bases.map((basis) => linesLeft(readable, basis).places);
  for (const [n, line] of readable.entries())
    if (others.every((places) => places[n] === one![n])) goBy(line, shared[one![n] ?? -1]);
  const rest = readable.filter(({ known }) => !known);
  countThrough(
    rest.filter(({ stored }) => stored!.id !== undefined),
    new Set(shared.map((row) => row.slot)),
  );
  for (const line of rest) if (!line.known) line.trouble = "ambiguous";
}

// Without a basis, the sender's list can still show that a record of an older version is gone, whose
// time others may have had to give way to. If it also has a record that is left, by an ID that comes
// from its time alone, then that ID may have been the other's. No distance between them rules it out.
function withholdUnbound(readable: Line[], sent: string[]) {
  const present = new Set(readable.map(({ known }) => known?.id));
  const unbound = readable.filter(({ stored, known }) => known && stored!.id === undefined);
  const credited = unbound.some(({ known }) => sent.includes(known!.id));
  const gone = sent.some((id) => !present.has(id) && isoOf(Date.parse(id)) === id);
  if (!credited || !gone) return false;
  for (const line of unbound) {
    line.known = undefined;
    line.trouble = "ambiguous";
  }
  return true;
}

// The records up to the last one without an ID, unless an unreadable line hides what came before.
function basisOf(lines: Line[], prefix: LegacyRow[] = []) {
  const broken = lines.findIndex(({ known }) => !known);
  const whole = broken < 0 ? lines : lines.slice(0, broken);
  const rows = whole
    .slice(0, whole.findLastIndex(({ stored }) => stored!.id === undefined) + 1)
    .map(({ stored, known }): LegacyRow => {
      const { event, source, checkedAt, due, issue, id, closes } = stored!;
      const facts = { event, source, checkedAt: checkedAt.toISOString(), due, issue, id, closes };
      return { ...facts, slot: known!.time, name: known!.id };
    });
  const all = prefix.length ? [...prefix, ...rows] : rows;
  return legacyBasis.safeParse({ version: 1, rows: all }).success ? all : undefined;
}

// A repair can leave two names for one row. An old sender counts copies
// but cannot see the deleted pairs. Its receipts can belong to either history.
function checkRollbackIds(
  lines: Line[],
  added: Line[],
  firstDeleted: Map<string, number>,
  progress: StockAlertProgress | "unreadable" | undefined,
) {
  const unbound = new Set(typeof progress === "object" ? unboundReceipts(progress) : []);
  const through =
    typeof progress === "object" && !progress.sent ? progress.sentThrough?.getTime() : undefined;
  // Save both sides of a collision before withholding either row. A receipt
  // for a saved ID may belong to another row under the rollback sender.
  const rollbackIds = new Set(lines.map(({ rollbackId }) => rollbackId));
  const fresh = new Set(added);
  let passed = through === undefined;
  let passedEarlier = passed;
  let damage = false;
  for (const line of lines) {
    const { stored, known, rollbackId: old } = line;
    if (!known) damage = true;
    if (!stored) continue;
    if (!stored.id) {
      const shifted = known && old !== known.id;
      const disputed =
        shifted &&
        (progress === "unreadable" || !passed || !passedEarlier || (old && unbound.has(old)));
      // At a shared time, only an earlier deleted row could have used a
      // survivor's slot. Deleting a later row leaves the survivor's ID alone.
      const sharedReceipt =
        known &&
        unbound.has(known.id) &&
        ((firstDeleted.get(stored.checkedAt.toISOString()) ?? Infinity) < known.time ||
          (shifted && (fresh.has(line) || rollbackIds.has(known.id))));
      // A broken line can hide a time needed by a new row. A survivor
      // independently identified in the basis keeps its named recovery.
      if (!known || disputed || sharedReceipt || (damage && fresh.has(line))) {
        damage = true;
        line.rollbackId = undefined;
        line.known = undefined;
        line.trouble ??= "ambiguous";
      }
    }
    passed ||= known?.time === through;
    passedEarlier ||= line.rollbackTime === through;
  }
}

// Match surviving rows against the saved history before assigning any new
// slots. A cut need not leave the rows at their old positions, and a rollback
// can append more rows without IDs after the cut.
function afterRepair(
  lines: Line[],
  readable: Line[],
  basis: LegacyRow[],
  { rows, matched }: NonNullable<ReturnType<typeof repairedTail>>,
  progress: StockAlertProgress | "unreadable" | undefined,
) {
  matched.forEach((row, n) => goBy(readable[n]!, row));
  const previous = basis.slice(rows.length);
  const later = readable.slice(matched.length);
  // All saved bases agree here. A named record carrying the entire basis
  // was written after those rows, even if a later alert repeats their facts.
  const boundary = later.findIndex(
    ({ stored }) => stored!.id && stored!.legacyBasis?.rows.length === basis.length,
  );
  const candidates = boundary < 0 ? later : later.slice(0, boundary);
  const facts = new Set(previous.map(factsOf));
  const intact = previous.every(
    (row, n) => candidates[n] && factsOf(candidates[n].stored!) === factsOf(row),
  );
  const old = (line: Line) => facts.has(factsOf(line.stored!));
  // An unfamiliar row before another survivor could be a replacement.
  const count = intact ? previous.length : candidates.findLastIndex(old) + 1;
  const survivors = later.slice(0, count).filter(old);
  const places = placesIn(
    previous,
    survivors.map(({ stored }) => stored!),
  );
  for (const [n, line] of survivors.entries()) goBy(line, previous[places[n] ?? -1]);
  for (const line of later.slice(0, count)) if (!line.known) line.trouble = "ambiguous";
  const added = later.slice(count);
  // Without the final saved row, withhold possible edits until the boundary.
  const matchedEnd = intact || places.at(-1) === previous.length - 1;
  countThrough(
    matchedEnd
      ? added
      : added.filter(({ stored }, n) => stored!.id || (boundary >= 0 && count + n > boundary)),
    new Set(basis.map(({ slot }) => slot)),
  );
  const remaining = new Set(places);
  const firstDeleted = new Map<string, number>();
  for (const [n, row] of previous.entries())
    if (!row.id && !remaining.has(n) && !firstDeleted.has(row.checkedAt))
      firstDeleted.set(row.checkedAt, row.slot);
  checkRollbackIds(lines, added, firstDeleted, progress);
  return basisOf(added, basis) ?? basis;
}

interface Identified {
  // A repaired alert with no certain ID cannot be sent or closed, but opening
  // another incident for its day would duplicate it once the file is restored.
  withheld?: StoredRecord[];
  // The records at the start of the history as an older version left it, deleted ones included.
  gone: LegacyRow[];
  // What the sender keeps.
  basis?: LegacyRow[];
  // What a recovery of one of its alerts takes along.
  binding?: LegacyRow[];
  // An older version's closed pairs and final alert, even across a damaged line.
  pairs?: LegacyRow[];
  // Whether the history has the basis already.
  recorded: boolean;
  // The first line with a basis that another one contradicts.
  conflict?: number;
}

// Finds what each line goes by, and the basis that says so if a record had no ID.
function identify(
  lines: Line[],
  readProgress: () => StockAlertProgress | "unreadable" | undefined,
): Identified {
  const readable = lines.filter(({ stored }) => stored);
  const kept = readable.flatMap(({ stored }) =>
    stored!.legacyBasis ? [stored!.legacyBasis.rows] : [],
  );
  const conflictAfter = (shared: LegacyRow[]) =>
    readable.find(({ stored }) => (stored!.legacyBasis?.rows.length ?? 0) > shared.length)?.number;
  if (readable.every(({ stored }) => stored!.id !== undefined)) {
    // Each goes by its own ID. The basis only keeps the times that it and deleted records had.
    const { rows = [], agree, shared } = longestBasis(kept);
    const gone = agree ? rows : shared;
    for (const line of readable)
      goBy(
        line,
        gone.find((row) => row.id === line.stored!.id),
      );
    countThrough(
      readable.filter(({ known }) => !known),
      new Set(gone.map(({ slot }) => slot)),
    );
    return { gone, recorded: true, conflict: agree ? undefined : conflictAfter(shared) };
  }
  const progress = readProgress();
  const saved = typeof progress === "object" ? progress.legacyBasis?.rows : undefined;
  const restored = repairedTail(lines);
  if (restored) kept.push(restored.rows);
  const bases = saved ? [...kept, saved] : kept;
  const { rows: basis, agree, shared } = longestBasis(bases);
  if (!agree) {
    findShared(readable, bases, shared);
    const conflict = conflictAfter(shared);
    return { gone: shared, basis: saved, binding: shared, recorded: true, conflict };
  }
  if (restored && basis) {
    const longer = afterRepair(lines, readable, basis, restored, progress);
    const recorded = kept.some(({ length }) => length === longer.length);
    const withheld = readable.flatMap(({ trouble, stored }) =>
      trouble === "ambiguous" && stored?.event === "alert" ? [stored] : [],
    );
    return { gone: basis, basis: longer, binding: longer, recorded, withheld };
  }
  if (basis?.some((row, n) => !readable[n] || factsOf(row) !== factsOf(readable[n].stored!))) {
    findAgain(readable, basis);
    const inHistory = kept.some(({ length }) => length === basis.length);
    return { gone: basis, basis, binding: basis, recorded: inHistory };
  }
  countThrough(readable);
  if (!basis && progress === "unreadable") return { gone: [], recorded: true };
  if (!basis && typeof progress === "object" && withholdUnbound(readable, progress.sent ?? []))
    return { gone: [], recorded: true };
  const now = basisOf(lines);
  const longer = now && now.length > (basis?.length ?? 0) ? now : basis;
  const recorded = kept.some(({ length }) => length === longer?.length);
  // Damage can hide a time, so keep only the intact prefix for ordinary records.
  // But when closing the last alert after complete pairs, preserve the same evidence
  // placesIn needs if someone removes the damage and those pairs together.
  const across = lines.findIndex(({ stored }) => !stored);
  const afterDamage = across >= 0 && lines.slice(across).some(({ stored }) => stored && !stored.id);
  const complete = afterDamage ? basisOf(readable) : undefined;
  const pairs =
    complete && complete.length >= 3 && endsWithOpenAlert(complete) ? complete : undefined;
  return { gone: [], basis: longer, binding: longer, pairs, recorded };
}

type Known = Pick<StockAlert, "id" | "time" | "older">;

export interface StockHistory {
  withheld: Pick<StoredRecord, "source" | "due">[];
  // Each readable record with the alert it opens or closes, if any, and an error for each line that
  // nothing may be sent past, but for a recovery that is `sure`: whatever the line is, it closes
  // that alert.
  steps: (StockHistoryError | { record: StockAlert; opened?: StockAlert; sure?: boolean })[];
  // The alerts that no recovery has closed, oldest first.
  open: StockAlert[];
  // Whether an earlier version would close this alert with the next recovery.
  closesNext: (alert: Named) => boolean;
  // The alerts that a delivery closes for an earlier version alone, as the two don't agree on which
  // recovery closed them. The name can be one that only that version gives.
  strays: Named[];
  lastCheckedAt?: Date;
  // What someone has to look at, once a check has recorded what it found.
  failure?: StockHistoryError;
  // The IDs that an older version may have sent, in the order it sent them.
  sequence: (StockHistoryError | Known)[];
  basis?: LegacyRow[];
  // What goes with a new record: the first that can take it, or one that closes this alert.
  basisFor: (first: boolean, closes?: StockAlert) => z.infer<typeof legacyBasis> | undefined;
  pairsFor: (closes?: StockAlert) => LegacyRow[] | undefined;
}

// The one reading of a shop's two files, for the check and the sender alike. It alone decides what
// a record without an ID goes by, and what to do about a line that can't be used:
// - A person who deletes records of an older version leaves the others the IDs they had, as the
//   basis says. If nothing says which record one is, it goes by none.
// - The check goes on with every other record and then fails, unless a good record followed a line
//   that is only damaged. The sender stops at the line. Nothing is repaired or made up.
export function resolveStockHistory(
  history: Buffer,
  readProgress: () => StockAlertProgress | "unreadable" | undefined,
): StockHistory {
  const lines = readLines(history);
  const own = lines.filter(({ stored }) => !stored?.copy);
  const {
    gone,
    basis,
    binding,
    pairs,
    recorded,
    conflict,
    withheld = [],
  } = identify(own, readProgress);
  const earlier = readAsEarlier(lines);
  const errorAt = (number: number, trouble: Trouble) =>
    new StockHistoryError(`line ${number} of the stock alerts ${TROUBLES[trouble]}`);

  const steps: StockHistory["steps"] = [];
  const goneIds = new Set(gone.map((row) => row.name));
  const sequence: StockHistory["sequence"] = gone.map((row) => ({
    ...{ id: row.name, time: row.slot, older: row.id === undefined },
  }));
  // Nobody can say which records came next.
  if (conflict !== undefined) sequence.push(errorAt(conflict, "ambiguous"));
  // The alerts that share an ID are one to the receiver, and close together.
  const open = new Map<string, StockAlert[]>();
  const latest = new Map<string, StockAlert>();
  const alerts = new Map<string, StockAlert>();
  // The alerts that both versions close with the same recovery.
  const agreed = new Set<string>();
  // The progress knows a record by its ID alone, so only one of those with the same ID can count.
  const used = new Set<string>();
  const key = uidOf;
  let lastCheckedAt: Date | undefined;
  let damage: StockHistoryError | undefined;
  // Whether a line since the last alert can have been one too.
  let hidden = false;
  let doubt: StockHistoryError | undefined;
  for (const line of lines) {
    const { number, stored, known, trouble } = line;
    if (stored?.copy) {
      const { source, id, closes } = stored as Named;
      if (closes !== undefined) {
        const uid = key(source, closes);
        const copied = earlier.alerts.get(uid);
        if (earlier.closes.get(line) === uid) agreed.add(uid);
        const time = stored.checkedAt.getTime();
        if (copied) {
          const opened = { ...copied, time: copied.checkedAt.getTime(), older: false };
          steps.push({ record: { ...stored, id, time, older: false }, opened, sure: true });
        }
        continue;
      }
      // An earlier version closes this alert with a recovery that names none. So does this one.
      const copied = alerts.get(key(source, id));
      if (copied) latest.set(source, copied);
      else latest.delete(source);
      continue;
    }
    // If records are gone, those left can all be certain. Someone still has to look.
    if (number === conflict && binding && !doubt)
      steps.push((doubt = errorAt(number, "ambiguous")));
    if (!stored || !known) {
      const error = errorAt(number, trouble ?? "invalid");
      steps.push(error);
      sequence.push(error);
      damage = error;
      hidden = true;
      if (trouble === "ambiguous") {
        doubt ??= error;
        lastCheckedAt = stored!.checkedAt;
        // A recovery after it may be this one's, so it closes none before it.
        latest.delete(stored!.source);
      }
      continue;
    }
    damage = undefined;
    lastCheckedAt = stored.checkedAt;
    const record: StockAlert = { ...stored, ...known, older: stored.id === undefined };
    const { source, closes, id, legacyBasis: own } = record;
    if (!goneIds.has(id)) sequence.push({ id, time: record.time, older: record.older });
    let opened: StockAlert | undefined;
    if (record.event === "alert") {
      hidden = false;
      if (!used.has(id) || open.has(key(source, id))) opened = record;
      if (opened) {
        alerts.set(key(source, id), record);
        latest.set(source, record);
        open.set(key(source, id), [...(open.get(key(source, id)) ?? []), record]);
      }
    } else if (!used.has(id)) {
      // An older version had one alert open at a time, so its recoveries close the shop's latest. A
      // person can delete an alert, which leaves its recovery with none: closing another in its
      // place would hide a delivery that is still missing. So would one that took over its ID.
      const named = closes === undefined ? [] : (open.get(key(source, closes)) ?? []);
      if (closes === undefined) opened = latest.get(source);
      else opened = own?.opening === undefined ? named.at(-1) : named.find(({ older }) => older);
      if (opened) {
        const uid = key(source, opened.id);
        open.delete(uid);
        if (earlier.closes.get(line) === uid) agreed.add(uid);
      }
    }
    if (opened) used.add(id);
    const sure = closes !== undefined || (!hidden && opened && agreed.has(key(source, opened.id)));
    steps.push({ record, opened, sure });
  }
  return {
    ...{ steps, sequence, lastCheckedAt, basis, withheld, failure: doubt ?? damage },
    open: [...open.values()].map((alerts) => alerts.at(-1)!),
    closesNext: ({ source, id }) => earlier.last === key(source, id),
    strays: [...new Map<string, Named>([...alerts, ...earlier.alerts])]
      .filter(([uid]) => !agreed.has(uid) && !open.has(uid))
      .map(([, alert]) => alert),
    pairsFor: (closes) => (closes?.older && pairs?.at(-1)?.name === closes.id ? pairs : undefined),
    basisFor: (first, closes) => {
      const rows = binding;
      if (!rows?.length) return undefined;
      const opening = rows.findIndex((row) => row.id === undefined && row.name === closes?.id);
      if (opening < 0) return first && !recorded && !doubt ? { version: 1, rows } : undefined;
      // One that only has the ID of a deleted alert is none of these.
      const alerts = open.get(key(closes!.source, closes!.id)) ?? [];
      if (!alerts.some(({ older }) => older)) return undefined;
      return { version: 1, rows, opening };
    },
  };
}

// Survives a power cut: the old file or the new one, and never the old one again once this returns.
export function replaceFile(path: string, contents: string | Buffer) {
  writeFileSync(path + ".next", contents, { mode: 0o600, flush: true });
  renameSync(path + ".next", path);
  const directory = openSync(dirname(path), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}
