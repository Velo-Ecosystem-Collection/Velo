import { Contract, xdr } from "@stellar/stellar-sdk";

import { assertValidContractId } from "./validation.ts";

export type ContractInstanceExecutable =
  | { kind: "wasm"; wasmHash: string; codeKey: xdr.LedgerKey }
  | { kind: "unsupported" }
  | { kind: "unavailable" };

/** Derive the ledger key for a WASM code hash discovered from an instance entry. */
export function deriveContractCodeKey(wasmHash: string): xdr.LedgerKey {
  if (!/^[0-9a-f]{64}$/i.test(wasmHash)) {
    throw new Error("Invalid WASM hash");
  }

  return xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: xdr.Hash.fromXDR(wasmHash, "hex") }),
  );
}

/** Derive the persistent ledger key for a checksum-valid Soroban contract ID. */
export function deriveContractInstanceKey(contractId: string): xdr.LedgerKey {
  const normalizedContractId = assertValidContractId(contractId);
  return new Contract(normalizedContractId).getFootprint();
}

/** Resolve the executable from an RPC-decoded instance entry when it matches the requested key. */
export function decodeContractInstanceExecutable(
  instanceKey: xdr.LedgerKey,
  entry: xdr.LedgerEntryData | undefined,
): ContractInstanceExecutable {
  try {
    if (instanceKey.switch().name !== "contractData" || !entry) {
      return { kind: "unavailable" };
    }

    const expectedKey = instanceKey.contractData();
    const contractData = entry.contractData();
    const contractInstanceKey = contractData.key();

    if (
      expectedKey.key().switch().name !== "scvLedgerKeyContractInstance" ||
      expectedKey.durability().name !== "persistent" ||
      contractInstanceKey.switch().name !== "scvLedgerKeyContractInstance" ||
      contractData.durability().name !== "persistent" ||
      contractData.contract().toXDR("hex") !== expectedKey.contract().toXDR("hex")
    ) {
      return { kind: "unavailable" };
    }

    const executable = contractData.val().instance().executable();
    const executableKind = executable.switch().name;

    if (executableKind === "contractExecutableStellarAsset") {
      return { kind: "unsupported" };
    }

    if (executableKind !== "contractExecutableWasm") {
      return { kind: "unavailable" };
    }

    const wasmHash = executable.wasmHash();
    if (wasmHash.length !== 32) {
      return { kind: "unavailable" };
    }

    const normalizedWasmHash = wasmHash.toString("hex");
    return {
      kind: "wasm",
      wasmHash: normalizedWasmHash,
      codeKey: deriveContractCodeKey(normalizedWasmHash),
    };
  } catch {
    return { kind: "unavailable" };
  }
}
