import { expect } from "vitest";

interface Saved {
  id?: string;
  event: string;
  checkedAt: string;
  due: string;
  issue: string | null;
  source?: string;
  closes?: string;
  copy?: true;
}

/**
 * A shop's records without those that are only for an earlier version. Each copy of an alert has to
 * be exactly that alert, right before the recovery that closes it. `before` is what came earlier.
 */
export function withoutCopies<T extends Saved>(rows: T[], before: Saved[] = []): T[] {
  for (const [at, row] of rows.entries()) {
    if (!row.copy) continue;
    if (row.event === "recovery") {
      const last = [...before, ...rows.slice(0, at)].findLast((one) => one.event === "alert");
      if (last?.id !== undefined) expect(last.id).toBe(row.closes);
      else expect(last).toBeDefined();
      continue;
    }
    expect(rows[at + 1]).toMatchObject({ event: "recovery", closes: row.id });
    const { id, event, source, checkedAt, due, issue } = row;
    expect(row).toEqual({ id, event, source, checkedAt, due, issue, copy: true });
    const said = JSON.stringify([event, source, checkedAt, due, issue]);
    const same = [...before, ...rows.slice(0, at)].filter(
      (one) =>
        !one.copy &&
        (one.id ?? id) === id &&
        JSON.stringify([one.event, one.source, one.checkedAt, one.due, one.issue]) === said,
    );
    expect(same.length).toBeGreaterThan(0);
  }
  return rows.filter((row) => !row.copy);
}
