export const STELLAR_EXPERT_TESTNET_ORIGIN = "https://stellar.expert/explorer/testnet";

/** Build a Testnet transaction lookup only from a 64-character hexadecimal hash. */
export function getTestnetTransactionExplorerUrl(hash: string): string | null {
  if (!/^[a-f\d]{64}$/i.test(hash)) return null;
  return `${STELLAR_EXPERT_TESTNET_ORIGIN}/tx/${hash}`;
}
