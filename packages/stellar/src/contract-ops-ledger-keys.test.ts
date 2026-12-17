import assert from "node:assert/strict";
import test from "node:test";

import { Address, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";

import {
  decodeContractInstanceExecutable,
  deriveContractInstanceKey,
} from "./contract-ops-ledger-keys.ts";

function makeInstanceEntry(
  contractId: string,
  executable: xdr.ContractExecutable,
  options: {
    durability?: xdr.ContractDataDurability;
    key?: xdr.ScVal;
    value?: xdr.ScVal;
  } = {},
): xdr.LedgerEntryData {
  const instanceKey = options.key ?? xdr.ScVal.scvLedgerKeyContractInstance();
  const value =
    options.value ??
    xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable, storage: null }));

  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(contractId).toScAddress(),
      key: instanceKey,
      durability: options.durability ?? xdr.ContractDataDurability.persistent(),
      val: value,
    }),
  );
}

const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
const wasmHash = Buffer.alloc(32, 2);

test("derives a persistent instance key from a normalized contract ID", () => {
  const key = deriveContractInstanceKey(` ${contractId.toLowerCase()} `);
  const keyData = xdr.LedgerKey.fromXDR(key.toXDR("base64"), "base64").contractData();

  assert.equal(keyData.contract().toXDR("hex"), new Address(contractId).toScAddress().toXDR("hex"));
  assert.equal(keyData.key().switch().name, "scvLedgerKeyContractInstance");
  assert.equal(keyData.durability().name, "persistent");
});

test("rejects invalid checksums and classic account IDs", () => {
  const invalidContractId = `${contractId.slice(0, -1)}${contractId.endsWith("A") ? "B" : "A"}`;

  assert.throws(() => deriveContractInstanceKey(invalidContractId), /Invalid Stellar contract ID/);
  assert.throws(
    () => deriveContractInstanceKey(Keypair.random().publicKey()),
    /Invalid Stellar contract ID/,
  );
});

test("decodes a matching WASM instance and derives the code key from its hash", () => {
  const instanceKey = deriveContractInstanceKey(contractId);
  const entry = makeInstanceEntry(
    contractId,
    xdr.ContractExecutable.contractExecutableWasm(wasmHash),
  );
  const result = decodeContractInstanceExecutable(instanceKey, entry);

  assert.equal(result.kind, "wasm");
  if (result.kind !== "wasm") return;

  assert.equal(result.wasmHash, wasmHash.toString("hex"));
  const codeKey = xdr.LedgerKey.fromXDR(result.codeKey.toXDR("base64"), "base64").contractCode();
  assert.deepEqual(codeKey.hash(), wasmHash);
});

test("classifies a confirmed Stellar Asset Contract executable as unsupported", () => {
  const instanceKey = deriveContractInstanceKey(contractId);
  const entry = makeInstanceEntry(
    contractId,
    xdr.ContractExecutable.contractExecutableStellarAsset(),
  );

  assert.deepEqual(decodeContractInstanceExecutable(instanceKey, entry), { kind: "unsupported" });
});

test("returns unavailable for a missing entry", () => {
  assert.deepEqual(
    decodeContractInstanceExecutable(deriveContractInstanceKey(contractId), undefined),
    {
      kind: "unavailable",
    },
  );
});

test("returns unavailable when the entry belongs to another contract", () => {
  const foreignContractId = StrKey.encodeContract(Buffer.alloc(32, 3));
  const entry = makeInstanceEntry(
    foreignContractId,
    xdr.ContractExecutable.contractExecutableWasm(wasmHash),
  );

  assert.deepEqual(decodeContractInstanceExecutable(deriveContractInstanceKey(contractId), entry), {
    kind: "unavailable",
  });
});

test("returns unavailable for a non-instance key, temporary entry, or malformed value", () => {
  const instanceKey = deriveContractInstanceKey(contractId);
  const wasmExecutable = xdr.ContractExecutable.contractExecutableWasm(wasmHash);

  assert.deepEqual(
    decodeContractInstanceExecutable(
      xdr.LedgerKey.account(
        new xdr.LedgerKeyAccount({ accountId: Keypair.random().xdrAccountId() }),
      ),
      makeInstanceEntry(contractId, wasmExecutable),
    ),
    { kind: "unavailable" },
  );
  assert.deepEqual(
    decodeContractInstanceExecutable(
      instanceKey,
      makeInstanceEntry(contractId, wasmExecutable, {
        durability: xdr.ContractDataDurability.temporary(),
      }),
    ),
    { kind: "unavailable" },
  );
  assert.deepEqual(
    decodeContractInstanceExecutable(
      instanceKey,
      makeInstanceEntry(contractId, wasmExecutable, { value: xdr.ScVal.scvVoid() }),
    ),
    { kind: "unavailable" },
  );
  assert.deepEqual(
    decodeContractInstanceExecutable(
      instanceKey,
      makeInstanceEntry(contractId, wasmExecutable, { key: xdr.ScVal.scvSymbol("other") }),
    ),
    { kind: "unavailable" },
  );
});
