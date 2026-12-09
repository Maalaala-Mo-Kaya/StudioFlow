// What a client would really hand over, from the peso bills and coins.
const PIECES = [1000, 500, 200, 100, 50, 20, 10, 5, 1];

/**
 * True when someone paying `due` could hand over `cash`: some set of bills and coins makes it with
 * none to spare (each one is bigger than the change), or the extra turns the change into one bill
 * (₱1,045 for ₱945, to get ₱100 back). ₱5,000 for ₱945 or ₱1,001 for ₱999 are not.
 */
export function wouldHandOver(cash: number, due: number): boolean {
  const change = cash - due;
  if (change <= 0 || [20, 50, 100, 200, 500].includes(change)) return true;
  const pieces = PIECES.filter((piece) => piece > change);
  if (!pieces.length) return false;
  // Anything above ₱2,000 is whole ₱1,000 bills.
  const whole = Math.floor(cash);
  const rest = whole > 2000 ? 2000 + ((whole - 2000) % 1000) : whole;
  const made = [true];
  for (let sum = 1; sum <= rest; sum++) made[sum] = pieces.some((piece) => piece <= sum && made[sum - piece]);
  return made[rest];
}

/** One-tap cash amounts: the exact one first, then up to 3 likely ones above it. */
export function quickCashFor(due: number): number[] {
  if (due <= 0) return [];
  const next = (step: number) => Math.ceil(due / step) * step;
  const above = (values: number[]) => [...new Set(values)].filter((value) => value > due && wouldHandOver(value, due));
  const common = above([next(100), next(500), next(1000)]);
  const likely = common.length < 3 ? above([next(50), ...common]) : common;
  return [due, ...likely.sort((a, b) => a - b).slice(0, 3)];
}
