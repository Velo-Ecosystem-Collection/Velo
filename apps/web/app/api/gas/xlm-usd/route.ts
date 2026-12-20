import { stellarConfig, STELLAR_TESTNET_NETWORK_PASSPHRASE } from "@/core/config/stellar";
import { withRouteTelemetry } from "@/core/observability";
import { parseReflectorPriceQuote } from "@/core/stellar/reflector-price";
import {
  Account,
  BASE_FEE,
  Contract,
  nativeToScVal,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

export const runtime = "nodejs";

const REFLECTOR_TESTNET_CONTRACT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const QUOTE_CACHE_TTL_MS = 30_000;
const SIMULATION_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

let cachedQuote: { price: string; timestamp: number; fetchedAt: number } | undefined;

function response(body: unknown, status: number, cacheControl: string) {
  return Response.json(body, { status, headers: { "Cache-Control": cacheControl } });
}

async function readXlmUsdPrice() {
  const server = new rpc.Server(stellarConfig.rpcUrl, { timeout: 3_000 });
  const asset = xdr.ScVal.scvVec([
    nativeToScVal("Other", { type: "symbol" }),
    nativeToScVal("XLM", { type: "symbol" }),
  ]);
  const transaction = new TransactionBuilder(new Account(SIMULATION_SOURCE, "0"), {
    fee: BASE_FEE,
    networkPassphrase: STELLAR_TESTNET_NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(REFLECTOR_TESTNET_CONTRACT).call("lastprice", asset))
    .setTimeout(30)
    .build();
  const simulation = await server.simulateTransaction(transaction);

  if (rpc.Api.isSimulationError(simulation) || !simulation.result?.retval) {
    throw new Error("Reflector price read failed.");
  }

  const priceData = scValToNative(simulation.result.retval);
  if (!priceData || typeof priceData !== "object") {
    throw new Error("Reflector returned invalid price data.");
  }

  return parseReflectorPriceQuote(priceData);
}

export const GET = withRouteTelemetry("gas.reflector_xlm_usd", async () => {
  try {
    const now = Date.now();
    const nowSeconds = Math.floor(now / 1000);
    if (cachedQuote && now - cachedQuote.fetchedAt < QUOTE_CACHE_TTL_MS) {
      const quote = parseReflectorPriceQuote(cachedQuote, nowSeconds);
      return response(quote, 200, "private, max-age=30");
    }

    const quote = await readXlmUsdPrice();
    cachedQuote = { ...quote, fetchedAt: now };
    return response(quote, 200, "private, max-age=30");
  } catch {
    return response({ error: "Reflector price is temporarily unavailable." }, 503, "no-store");
  }
});
