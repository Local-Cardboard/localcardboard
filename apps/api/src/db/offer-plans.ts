import type { Db } from "./query";

const MAX_PLANS = 12;
const MAX_SQL_BYTES = 24 * 1024;
const byPool = new WeakMap<Db, OfferPlans>();

export function offerPlansFor(pool: Db): OfferPlans {
  let plans = byPool.get(pool);
  if (!plans) byPool.set(pool, (plans = new OfferPlans()));
  return plans;
}

export function forgetOfferPlans(pool: Db): void {
  byPool.delete(pool);
}

export class OfferPlans {
  // Offer filters can generate many large statements. Evicting SQL from this set
  // wouldn't close the prepared statement in Postgres. Keep the cap per session.
  private readonly kept = new Set<string>();
  private lastUnprepared?: string;

  reuse(statement: string): boolean {
    if (this.kept.has(statement)) return true;
    if (this.kept.size >= MAX_PLANS || Buffer.byteLength(statement) > MAX_SQL_BYTES) return false;
    if (this.lastUnprepared !== statement) {
      this.lastUnprepared = statement;
      return false;
    }
    this.kept.add(statement);
    return true;
  }
}
