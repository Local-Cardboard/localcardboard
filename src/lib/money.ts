import type { Money } from "./contract";

// Whole cents as the contract's decimal text: 77 is "0.77". Exact at any size.
export function moneyFromCents(cents: number | bigint): Money {
  const whole = BigInt(cents);
  return `${whole / 100n}.${String(whole % 100n).padStart(2, "0")}`;
}
