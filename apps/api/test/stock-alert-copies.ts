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
 * A shop's records without the copies of alerts, which only an earlier version reads. Each copy has
 * to be exactly its alert, right before the recovery that closes it. `before` is what came earlier.
 */
export function withoutCopies<T extends Saved>(rows: T[], before: Saved[] = []): T[] {
  for (const [at, row] of rows.entries()) {
    if (!row.copy) continue;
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
