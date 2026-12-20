export const REFLECTOR_XLM_USD_DECIMALS = 14;
export const REFLECTOR_MAX_AGE_SECONDS = 15 * 60;

export type ReflectorPriceQuote = {
  price: string;
  timestamp: number;
};

function readInteger(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) return BigInt(value);
  return null;
}

export function parseReflectorPriceQuote(
  value: unknown,
  nowSeconds = Math.floor(Date.now() / 1000),
): ReflectorPriceQuote {
  if (!value || typeof value !== "object") throw new Error("Invalid Reflector price quote.");

  const quote = value as { price?: unknown; timestamp?: unknown };
  const price = readInteger(quote.price);
  const timestamp = readInteger(quote.timestamp);
  if (
    price === null ||
    price <= 0n ||
    timestamp === null ||
    timestamp <= 0n ||
    timestamp > BigInt(Number.MAX_SAFE_INTEGER) ||
    timestamp > BigInt(nowSeconds) ||
    BigInt(nowSeconds) - timestamp > BigInt(REFLECTOR_MAX_AGE_SECONDS)
  ) {
    throw new Error("Invalid or stale Reflector price quote.");
  }

  return { price: price.toString(), timestamp: Number(timestamp) };
}

export function formatReflectorCapUsd(
  capStroops: string | null,
  quote: ReflectorPriceQuote,
): string | null {
  if (capStroops === null || !/^(0|[1-9]\d*)$/.test(capStroops)) return null;

  const price = BigInt(quote.price);
  const numerator = BigInt(capStroops) * price * 100n;
  const denominator = 10n ** BigInt(7 + REFLECTOR_XLM_USD_DECIMALS);
  const roundedCents = (numerator + denominator / 2n) / denominator;
  const wholeDollars = (roundedCents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = (roundedCents % 100n).toString().padStart(2, "0");

  return `$${wholeDollars}.${cents}`;
}

export function formatReflectorTimestamp(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString().replace("T", " ").replace(".000Z", " UTC");
}
