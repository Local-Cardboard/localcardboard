import type { Money } from "./contract";

// Whole cents as the contract's decimal text: 77 is "0.77". Exact at any size.
export function moneyFromCents(cents: number | bigint): Money {
  if (typeof cents === "number" && Number.isSafeInteger(cents) && cents >= 0) {
    const rest = cents % 100;
    const whole = (cents - rest) / 100;
    return rest < 10 ? `${whole}.0${rest}` : `${whole}.${rest}`;
  }
  const whole = BigInt(cents);
  return `${whole / 100n}.${String(whole % 100n).padStart(2, "0")}`;
}
