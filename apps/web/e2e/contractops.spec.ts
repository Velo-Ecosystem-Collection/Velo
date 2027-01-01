import { expect, test, type Page } from "@playwright/test";

import type { GasFixtureBrowserApi, GasFixtureConfig } from "./fixtures/store";

const FIXTURE_STORAGE_KEY = "velo:e2e:gas-fixture";
const ownerProjectUrl = "/projects/project-gas-owner/contractops";
const memberProjectUrl = "/projects/project-gas-member/contractops";
const prepareExtensionName = "contract_ops/action:prepareExtension";
const submitExtensionName = "contract_ops/action:submitExtension";
const reconcileExtensionName = "contract_ops/action:reconcileExtension";
const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const wasmHash = "a".repeat(64);
const ownerAddress = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const editorAddress = "GDJI5PQTBNDY3RHOV7WXGOMAL2S54WQRS6ZOKHOE7BNMFO7GCAH7TR5R";
const signTransactionName = "wallet/signTransaction";

declare global {
  interface Window {
    __veloGasE2E?: GasFixtureBrowserApi;
  }
}

async function gotoContractOps(page: Page, config: GasFixtureConfig, url = ownerProjectUrl) {
  await page.addInitScript(
    ({ key, value }) => {
      if (!window.localStorage.getItem(key)) {
        window.localStorage.setItem(key, JSON.stringify(value));
      }
    },
    { key: FIXTURE_STORAGE_KEY, value: config },
  );
  await page.goto(url);
  await expect.poll(() => page.evaluate(() => Boolean(window.__veloGasE2E))).toBe(true);
}

async function fixtureCalls(page: Page) {
  return page.evaluate(() => window.__veloGasE2E?.getCalls() ?? []);
}

async function fixtureCallCount(page: Page, functionName: string) {
  return (await fixtureCalls(page)).filter((call) => call.functionName === functionName).length;
}

function preparedExtension(entryKind: "instance" | "code", sourceAddress: string) {
  const baselineLiveUntil = entryKind === "instance" ? 1_010_000 : 1_020_000;
  const extendTo = entryKind === "instance" ? 12_000 : 22_000;
  return {
    status: "prepared",
    preparationId: "contractops-extension-preparation-e2e",
    preparedHash: "c".repeat(64),
    expiresAt: Date.parse("2026-09-16T12:02:00.000Z"),
    unsignedXdr: "unsigned-testnet-envelope",
    review: {
      network: "testnet",
      contractId,
      entryKind,
      sourceAddress,
      baseline: {
        liveUntilLedgerSeq: baselineLiveUntil,
        observedLedger: 1_000_000,
        observedAt: Date.parse("2026-09-16T12:00:00.000Z"),
        remainingLedgers: entryKind === "instance" ? 10_000 : 20_000,
        wasmHash,
      },
      extendTo,
      simulationLedger: 1_000_012,
      inclusionFeeStroops: 100,
      resourceFeeStroops: "180000",
      totalFeeStroops: 180_100,
    },
  };
}

async function prepareExtensionReview(
  page: Page,
  entryKind: "instance" | "code",
  sourceAddress: string,
) {
  const entryName = entryKind === "instance" ? "Contract instance" : "WASM code";
  const entry = page.getByRole("region", { name: entryName }).first();
  await entry.getByRole("button", { name: "Review extension" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Requested lifetime in ledgers")
    .fill(entryKind === "instance" ? "12000" : "22000");
  await dialog.getByRole("button", { name: "Prepare review" }).click();
  await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
    name: prepareExtensionName,
    result: preparedExtension(entryKind, sourceAddress),
  });
  await expect(
    dialog.getByRole("heading", { name: "Simulated transaction details" }),
  ).toBeVisible();
  return dialog;
}

async function reloadContractOps(page: Page) {
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(window.__veloGasE2E))).toBe(true);
}

test.describe("ContractOps project route (simulated)", () => {
  test("links ContractOps from Observe for the selected project by keyboard", async ({ page }) => {
    await page.addInitScript(
      ({ key, value }) => {
        localStorage.setItem(key, JSON.stringify(value));
      },
      {
        key: FIXTURE_STORAGE_KEY,
        value: { session: "settings-owner", projectId: "project-gas-owner" },
      },
    );
    await page.goto("/dashboard");
    await expect.poll(() => page.evaluate(() => Boolean(window.__veloGasE2E))).toBe(true);

    const projectSwitcher = page.getByRole("button", { name: /Owner Gas Project/ }).first();
    await projectSwitcher.click();
    await page.getByRole("menuitem", { name: /member-only-gas-project/ }).click();
    await expect(projectSwitcher).toContainText("/member-only-gas-project");

    await page.getByRole("button", { name: "Observe", exact: true }).click();
    const contractOpsLink = page.getByRole("link", { name: "ContractOps" });
    await expect(contractOpsLink).toHaveAttribute(
      "href",
      "/projects/project-gas-member/contractops",
    );
    await contractOpsLink.focus();
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL(memberProjectUrl);
    await expect(page.getByRole("heading", { name: "Tracked contracts" })).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Tracked Testnet contracts" }).getByRole("listitem"),
    ).toHaveCount(2);
    await expect(contractOpsLink).toHaveAttribute("data-active", "true");
  });

  test("shows the authorized project's tracked contracts and loads another page", async ({
    page,
  }) => {
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });

    await expect(page.getByRole("heading", { name: "ContractOps" })).toBeVisible();
    await expect(page.getByText("Testnet", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Tracked contracts" })).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Tracked Testnet contracts" }).getByRole("listitem"),
    ).toHaveCount(20);
    await page.getByRole("button", { name: "Load more" }).click();
    await expect(
      page.getByRole("list", { name: "Tracked Testnet contracts" }).getByRole("listitem"),
    ).toHaveCount(25);
    await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);

    const trackerReads = (await fixtureCalls(page)).filter(
      (call) => call.functionName === "contract_ops/query:listByProject",
    );
    expect(trackerReads).toHaveLength(2);
    expect(trackerReads[0]?.args).toMatchObject({ projectId: "project-gas-owner" });
  });

  test("allows project viewers to read their tracked contracts", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(
      page,
      { session: "viewer", projectId: "project-gas-member" },
      memberProjectUrl,
    );

    await expect(page.getByRole("heading", { name: "Tracked contracts" })).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Tracked Testnet contracts" }).getByRole("listitem"),
    ).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Track contract" })).toHaveCount(0);
    await expect(page.getByLabel("Active Registry link")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Refresh/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Untrack contract/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Review extension" })).toHaveCount(0);
    await expect(
      page.getByText("Warn when remaining TTL is at or below 20,000 ledgers."),
    ).toBeVisible();
    await expect(page.getByLabel("Warn when remaining TTL is at or below")).toHaveCount(0);
    const firstTracker = page
      .getByRole("list", { name: "Tracked Testnet contracts" })
      .getByRole("listitem")
      .first();
    await expect(
      firstTracker.getByRole("region", { name: "Contract instance" }).getByText("Low TTL warning"),
    ).toHaveCount(1);
    await expect(
      firstTracker.getByRole("region", { name: "WASM code" }).getByText("Low TTL warning"),
    ).toHaveCount(1);
  });

  test("lets an owner review instance and code extension preparations without signing or submitting", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });

    const instance = page.getByRole("region", { name: "Contract instance" }).first();
    const instanceReviewButton = instance.getByRole("button", { name: "Review extension" });
    await instanceReviewButton.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: "Review contract instance extension" }),
    ).toBeVisible();
    await dialog.getByLabel("Requested lifetime in ledgers").fill("12000");
    await dialog.getByRole("button", { name: "Prepare review" }).click();
    await expect(dialog.getByRole("status")).toContainText("Reading the entry");

    const instanceCall = (await fixtureCalls(page)).find(
      (call) => call.functionName === prepareExtensionName,
    );
    expect(instanceCall?.args).toMatchObject({
      projectId: "project-gas-owner",
      trackerId: "tracker-project-gas-owner-0",
      contractId,
      sourceAddress: ownerAddress,
      network: "testnet",
      entryKind: "instance",
      expectedWasmHash: wasmHash,
      extendTo: 12_000,
    });
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: prepareExtensionName,
      result: preparedExtension("instance", ownerAddress),
    });
    await expect(dialog.getByText("10,000 ledgers")).toBeVisible();
    await expect(dialog.getByText("180,100 stroops")).toBeVisible();
    await expect(dialog.getByText("0.0180100 XLM")).toBeVisible();
    await dialog.getByRole("button", { name: "Close review" }).click();

    const code = page.getByRole("region", { name: "WASM code" }).first();
    await code.getByRole("button", { name: "Review extension" }).click();
    await page.getByRole("dialog").getByLabel("Requested lifetime in ledgers").fill("12000");
    await page.getByRole("dialog").getByRole("button", { name: "Prepare review" }).click();
    const codeCall = (await fixtureCalls(page)).filter(
      (call) => call.functionName === prepareExtensionName,
    )[1];
    expect(codeCall?.args).toMatchObject({ entryKind: "code", expectedWasmHash: wasmHash });
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: prepareExtensionName,
      result: preparedExtension("code", ownerAddress),
    });
    const codeDialog = page.getByRole("dialog");
    await expect(codeDialog.getByText(wasmHash)).toBeVisible();
    await expect(codeDialog.getByText("Review expires at UTC")).toBeVisible();
    await page.clock.fastForward(121_000);
    await expect(
      codeDialog.getByText("This review expired. Prepare a new review before continuing."),
    ).toBeVisible();
    await expect(codeDialog.getByRole("button", { name: "Prepare again" })).toBeVisible();

    expect(await page.evaluate(() => window.__veloGasE2E?.getSignTransactionCount())).toBe(0);
    expect(
      (await fixtureCalls(page)).filter((call) => /submit/i.test(call.functionName)),
    ).toHaveLength(0);
  });

  test("lets an editor prepare review and handles invalid input and stale responses", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "editor", projectId: "project-gas-owner" });

    const instance = page.getByRole("region", { name: "Contract instance" }).first();
    await instance.getByRole("button", { name: "Review extension" }).click();
    const dialog = page.getByRole("dialog");
    const lifetime = dialog.getByLabel("Requested lifetime in ledgers");
    await lifetime.fill("4294967296");
    await dialog.getByRole("button", { name: "Prepare review" }).click();
    await expect(dialog.getByRole("alert")).toContainText("1 to 4,294,967,295");
    expect(await fixtureCallCount(page, prepareExtensionName)).toBe(0);

    await lifetime.fill("12000");
    await dialog.getByRole("button", { name: "Prepare review" }).click();
    await page.evaluate(
      (name) => window.__veloGasE2E?.resolveNext(name, { status: "stale" }),
      prepareExtensionName,
    );
    await expect(dialog.getByRole("alert")).toContainText("entry changed or its baseline expired");
    const call = (await fixtureCalls(page)).find(
      (candidate) => candidate.functionName === prepareExtensionName,
    );
    expect(call?.args).toMatchObject({ sourceAddress: editorAddress, entryKind: "instance" });

    await lifetime.fill("12000");
    await dialog.getByRole("button", { name: "Prepare review" }).click();
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: prepareExtensionName,
      result: preparedExtension("instance", editorAddress),
    });
    await expect(dialog.getByText("12,000 ledgers")).toBeVisible();
    await dialog.getByRole("button", { name: "Close review" }).click();

    const code = page.getByRole("region", { name: "WASM code" }).first();
    await code.getByRole("button", { name: "Review extension" }).click();
    const codeDialog = page.getByRole("dialog");
    await codeDialog.getByLabel("Requested lifetime in ledgers").fill("12000");
    await codeDialog.getByRole("button", { name: "Prepare review" }).click();
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: prepareExtensionName,
      result: preparedExtension("code", editorAddress),
    });
    await expect(codeDialog.getByText(wasmHash)).toBeVisible();
    expect(await page.evaluate(() => window.__veloGasE2E?.getSignTransactionCount())).toBe(0);
  });

  test("requires explicit signing and submission for an instance extension", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });

    const dialog = await prepareExtensionReview(page, "instance", ownerAddress);
    expect(await fixtureCallCount(page, signTransactionName)).toBe(0);
    await expect(dialog.getByRole("button", { name: "Sign with wallet" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Close review" })).toBeEnabled();

    await dialog.getByRole("button", { name: "Sign with wallet" }).focus();
    await page.keyboard.press("Enter");

    const signCall = (await fixtureCalls(page)).find(
      (call) => call.functionName === signTransactionName,
    );
    expect(signCall?.args).toEqual({ xdr: "unsigned-testnet-envelope" });
    await expect(dialog.getByRole("status")).toContainText(
      "Wallet signature received. Transaction has not been submitted.",
    );
    await expect(dialog.getByRole("button", { name: "Submit to Testnet" })).toBeEnabled();
    expect(await fixtureCallCount(page, submitExtensionName)).toBe(0);
    await dialog.getByRole("button", { name: "Submit to Testnet" }).evaluate((button) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      }
    });
    await expect(dialog.getByRole("button", { name: "Submitting once…" })).toBeDisabled();
    expect(await fixtureCallCount(page, submitExtensionName)).toBe(1);
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: submitExtensionName,
      result: {
        status: "confirmed",
        transactionHash: "c".repeat(64),
        inclusionLedger: 1_000_020,
        verifiedObservation: {
          liveUntilLedgerSeq: 1_012_020,
          observedLedger: 1_000_021,
          observedAt: Date.now(),
          remainingLedgers: 11_999,
          wasmHash: "a".repeat(64),
        },
      },
    });
    await expect(dialog.getByRole("status")).toContainText(
      "the selected entry's TTL increased to ledger 1012020 in observation ledger 1000021",
    );
    await dialog.getByRole("button", { name: "Close review" }).click();
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(1);
    const receipts = page.getByRole("list", { name: "Testnet extension receipts" });
    const receipt = receipts.getByRole("listitem").first();
    await expect(receipt.getByText("Verified")).toBeVisible();
    await expect(receipt).toContainText("12,000 ledgers");
    await expect(receipt).toContainText("180,100 stroops");
    await expect(receipt).toContainText("Before signing");
    await expect(receipt).toContainText("After confirmation");
    await expect(
      receipt.getByRole("link", { name: "View on Stellar Expert Testnet" }),
    ).toHaveAttribute("href", `https://stellar.expert/explorer/testnet/tx/${"c".repeat(64)}`);
    const storedValues = await page.evaluate(() =>
      [...Object.keys(window.localStorage), ...Object.keys(window.sessionStorage)]
        .map((key) => window.localStorage.getItem(key) ?? window.sessionStorage.getItem(key) ?? "")
        .join("\n"),
    );
    expect(storedValues).not.toContain("unsigned-testnet-envelope");
    await reloadContractOps(page);
    const reloadedReceipt = page
      .getByRole("list", { name: "Testnet extension receipts" })
      .getByRole("listitem")
      .first();
    await expect(reloadedReceipt.getByText("Verified")).toBeVisible();
    await expect(reloadedReceipt).toContainText("11,999 ledgers");
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(1);
  });

  test("allows an editor to sign a code extension with their connected wallet", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "editor", projectId: "project-gas-owner" });

    const dialog = await prepareExtensionReview(page, "code", editorAddress);
    await dialog.getByRole("button", { name: "Sign with wallet" }).click();

    await expect(dialog.getByRole("status")).toContainText(
      "Wallet signature received. Transaction has not been submitted.",
    );
    expect(await fixtureCallCount(page, signTransactionName)).toBe(1);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(0);
    await dialog.getByRole("button", { name: "Submit to Testnet" }).click();
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: submitExtensionName,
      result: { status: "pending", transactionHash: "c".repeat(64) },
    });
    await expect(dialog.getByRole("status")).toContainText("Testnet accepted the transaction");
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(1);
  });

  test("keeps an unexpired review after wallet rejection and requires a new explicit click", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });
    const dialog = await prepareExtensionReview(page, "instance", ownerAddress);

    await page.evaluate(() => window.__veloGasE2E?.deferNextSigning());
    const signButton = dialog.getByRole("button", { name: "Sign with wallet" });
    await signButton.evaluate((button) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      }
    });
    await expect(dialog.getByRole("button", { name: "Waiting for wallet…" })).toBeDisabled();
    expect(await fixtureCallCount(page, signTransactionName)).toBe(1);

    await page.evaluate(() => window.__veloGasE2E?.rejectSigning("WALLET_REJECTED"));
    await expect(dialog.getByRole("alert")).toContainText("Signing was declined");
    await expect(
      page.getByRole("list", { name: "Testnet extension receipts" }).getByRole("listitem"),
    ).toHaveCount(0);
    await expect(signButton).toBeEnabled();
    await signButton.click();
    await expect(dialog.getByRole("status")).toContainText(
      "Wallet signature received. Transaction has not been submitted.",
    );
    expect(await fixtureCallCount(page, signTransactionName)).toBe(2);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(0);
    await expect(dialog.getByRole("button", { name: "Submit to Testnet" })).toBeEnabled();
  });

  test("recovers a pending code receipt after reload and verifies TTL without resubmitting", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "editor", projectId: "project-gas-owner" });

    const dialog = await prepareExtensionReview(page, "code", editorAddress);
    await dialog.getByRole("button", { name: "Sign with wallet" }).click();
    await dialog.getByRole("button", { name: "Submit to Testnet" }).click();
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: submitExtensionName,
      result: { status: "pending", transactionHash: "c".repeat(64) },
    });
    await dialog.getByRole("button", { name: "Close review" }).click();
    await expect(
      page.getByRole("list", { name: "Testnet extension receipts" }).getByText("Pending"),
    ).toBeVisible();

    await reloadContractOps(page);
    const receiptList = page.getByRole("list", { name: "Testnet extension receipts" });
    const receipt = receiptList.getByRole("listitem").first();
    await expect(receipt.getByText("Pending")).toBeVisible();
    await receipt.getByRole("button", { name: "Check status" }).click();
    const reconcileCall = (await fixtureCalls(page)).find(
      (call) => call.functionName === reconcileExtensionName,
    );
    expect(reconcileCall?.args).toEqual({
      projectId: "project-gas-owner",
      preparationId: "contractops-extension-preparation-e2e",
    });
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: reconcileExtensionName,
      result: {
        status: "confirmed",
        transactionHash: "c".repeat(64),
        inclusionLedger: 1_000_020,
      },
    });
    await expect(receipt.getByText("Confirmed · awaiting TTL verification")).toBeVisible();
    await expect(receipt).toContainText("1,000,020");
    await expect(receipt.getByRole("region", { name: "After confirmation" })).toContainText(
      "TTL reading unavailable.",
    );
    await receipt.getByRole("button", { name: "Retry TTL verification" }).click();
    const verifyCall = (await fixtureCalls(page)).filter(
      (call) => call.functionName === reconcileExtensionName,
    )[1];
    expect(verifyCall?.args).toEqual({
      projectId: "project-gas-owner",
      preparationId: "contractops-extension-preparation-e2e",
    });
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: reconcileExtensionName,
      result: {
        status: "confirmed",
        transactionHash: "c".repeat(64),
        inclusionLedger: 1_000_020,
        verifiedObservation: {
          liveUntilLedgerSeq: 1_022_020,
          observedLedger: 1_000_021,
          observedAt: Date.now(),
          remainingLedgers: 21_999,
          wasmHash,
        },
      },
    });
    await expect(receipt.getByText("Verified")).toBeVisible();
    await expect(receipt).toContainText("22,000 ledgers");
    await expect(receipt).toContainText("21,999 ledgers");
    await expect(receipt.getByRole("button", { name: "Check status" })).toHaveCount(0);
    await expect(receipt.getByRole("button", { name: "Retry TTL verification" })).toHaveCount(0);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(1);

    await reloadContractOps(page);
    const savedReceipt = page
      .getByRole("list", { name: "Testnet extension receipts" })
      .getByRole("listitem")
      .first();
    await expect(savedReceipt.getByText("Verified")).toBeVisible();
    await expect(savedReceipt).toContainText("21,999 ledgers");
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(1);
  });

  test("keeps receipt history project-scoped and readable to viewers after reload", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(
      page,
      { session: "settings-owner", projectId: "project-gas-member" },
      memberProjectUrl,
    );
    const dialog = await prepareExtensionReview(page, "instance", ownerAddress);
    await dialog.getByRole("button", { name: "Sign with wallet" }).click();
    await dialog.getByRole("button", { name: "Submit to Testnet" }).click();
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: submitExtensionName,
      result: { status: "pending", transactionHash: "c".repeat(64) },
    });
    await dialog.getByRole("button", { name: "Close review" }).click();
    await expect(
      page.getByRole("list", { name: "Testnet extension receipts" }).getByText("Pending"),
    ).toBeVisible();

    await page.goto(ownerProjectUrl);
    await expect(page.getByText("No extension receipts yet.")).toBeVisible();
    await page.evaluate((key) => {
      const config = JSON.parse(window.localStorage.getItem(key) ?? "{}");
      window.localStorage.setItem(
        key,
        JSON.stringify({ ...config, session: "viewer", projectId: "project-gas-member" }),
      );
    }, FIXTURE_STORAGE_KEY);
    await page.goto(memberProjectUrl);
    await expect(page.getByText("Member-only Gas Project")).toBeVisible();
    const viewerReceipt = page
      .getByRole("list", { name: "Testnet extension receipts" })
      .getByRole("listitem")
      .first();
    await expect(viewerReceipt.getByText("Pending")).toBeVisible();
    await expect(viewerReceipt.getByRole("button", { name: "Check status" })).toHaveCount(0);
    await expect(viewerReceipt.getByRole("button", { name: "Retry TTL verification" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "Review extension" })).toHaveCount(0);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(1);
  });

  test("preserves a pending receipt and sanitized feedback when recovery is interrupted", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "editor", projectId: "project-gas-owner" });
    const dialog = await prepareExtensionReview(page, "instance", editorAddress);
    await dialog.getByRole("button", { name: "Sign with wallet" }).click();
    await dialog.getByRole("button", { name: "Submit to Testnet" }).click();
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: submitExtensionName,
      result: { status: "pending", transactionHash: "c".repeat(64) },
    });
    await dialog.getByRole("button", { name: "Close review" }).click();
    await reloadContractOps(page);

    const receipt = page
      .getByRole("list", { name: "Testnet extension receipts" })
      .getByRole("listitem")
      .first();
    await receipt.getByRole("button", { name: "Check status" }).click();
    await page.evaluate(({ name, message }) => window.__veloGasE2E?.rejectNext(name, message), {
      name: reconcileExtensionName,
      message: "private RPC provider diagnostic",
    });
    await expect(receipt.getByRole("status")).toContainText("The check was interrupted");
    await expect(receipt.getByRole("status")).not.toContainText("private RPC provider diagnostic");
    await expect(receipt.getByText("Pending")).toBeVisible();
    await expect(receipt.getByRole("button", { name: "Check status" })).toBeEnabled();
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(1);
    await reloadContractOps(page);
    const savedReceipt = page
      .getByRole("list", { name: "Testnet extension receipts" })
      .getByRole("listitem")
      .first();
    await expect(savedReceipt.getByText("Pending")).toBeVisible();
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(1);
  });

  test("ignores a late wallet response after closing the review", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });
    const dialog = await prepareExtensionReview(page, "instance", ownerAddress);

    await page.evaluate(() => window.__veloGasE2E?.deferNextSigning());
    await dialog.getByRole("button", { name: "Sign with wallet" }).click();
    await dialog.getByRole("button", { name: "Close review" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.evaluate(
      (name) => window.__veloGasE2E?.resolveNext(name, "late-signed-xdr"),
      signTransactionName,
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(0);
  });

  test("invalidates a signing response after the wallet account changes", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });
    const dialog = await prepareExtensionReview(page, "instance", ownerAddress);

    await page.evaluate(() => window.__veloGasE2E?.deferNextSigning());
    await dialog.getByRole("button", { name: "Sign with wallet" }).click();
    await page.evaluate(() => window.__veloGasE2E?.configure({ session: "editor" }));
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.evaluate(
      (name) => window.__veloGasE2E?.resolveNext(name, "late-signed-xdr"),
      signTransactionName,
    );
    await expect(
      page
        .getByRole("dialog")
        .getByText("Wallet signature received. Transaction has not been submitted."),
    ).toHaveCount(0);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(0);
  });

  test("invalidates a signing response after switching wallet providers for the same account", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });
    const dialog = await prepareExtensionReview(page, "instance", ownerAddress);

    await page.evaluate(() => window.__veloGasE2E?.deferNextSigning());
    await dialog.getByRole("button", { name: "Sign with wallet" }).click();
    await page.evaluate(() =>
      window.__veloGasE2E?.configure({ session: "owner", walletId: "second-e2e-wallet" }),
    );
    await expect(dialog.getByRole("alert")).toContainText("Your wallet changed");

    await page.evaluate(
      (name) => window.__veloGasE2E?.resolveNext(name, "late-signed-xdr"),
      signTransactionName,
    );
    await expect(
      dialog.getByText("Wallet signature received. Transaction has not been submitted."),
    ).toHaveCount(0);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(0);
  });

  test("ignores a late wallet response after disconnecting", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });
    const dialog = await prepareExtensionReview(page, "instance", ownerAddress);

    await page.evaluate(() => window.__veloGasE2E?.deferNextSigning());
    await dialog.getByRole("button", { name: "Sign with wallet" }).click();
    await page.evaluate(() => window.__veloGasE2E?.configure({ session: "disconnected" }));
    await expect(page).toHaveURL(/\/login/);

    await page.evaluate(
      (name) => window.__veloGasE2E?.resolveNext(name, "late-signed-xdr"),
      signTransactionName,
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(0);
  });

  test("expires an in-flight signing handoff and discards its late result", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });
    const dialog = await prepareExtensionReview(page, "instance", ownerAddress);

    await page.evaluate(() => window.__veloGasE2E?.deferNextSigning());
    await dialog.getByRole("button", { name: "Sign with wallet" }).click();
    await page.clock.fastForward(121_000);
    await expect(
      dialog.getByText("This review expired. Prepare a new review before continuing."),
    ).toBeVisible();
    await page.evaluate(
      (name) => window.__veloGasE2E?.resolveNext(name, "late-signed-xdr"),
      signTransactionName,
    );
    await expect(
      dialog.getByText("Wallet signature received. Transaction has not been submitted."),
    ).toHaveCount(0);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSubmissionAttemptCount())).toBe(0);
  });

  test("discards a preparation response after the member cancels", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });

    const instance = page.getByRole("region", { name: "Contract instance" }).first();
    await instance.getByRole("button", { name: "Review extension" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Requested lifetime in ledgers").fill("12000");
    await dialog.getByRole("button", { name: "Prepare review" }).click();
    await expect(dialog.getByRole("button", { name: "Preparing review…" })).toBeDisabled();
    expect(await fixtureCallCount(page, prepareExtensionName)).toBe(1);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.evaluate(({ name, result }) => window.__veloGasE2E?.resolveNext(name, result), {
      name: prepareExtensionName,
      result: preparedExtension("instance", ownerAddress),
    });

    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => window.__veloGasE2E?.getSignTransactionCount())).toBe(0);
  });

  test("sanitizes a rejected extension preparation", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });

    const instance = page.getByRole("region", { name: "Contract instance" }).first();
    await instance.getByRole("button", { name: "Review extension" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Requested lifetime in ledgers").fill("12000");
    await dialog.getByRole("button", { name: "Prepare review" }).click();
    await page.evaluate(({ name, message }) => window.__veloGasE2E?.rejectNext(name, message), {
      name: prepareExtensionName,
      message: "provider response with secret-looking text",
    });

    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText("The review could not be prepared");
    await expect(alert).not.toContainText("provider response with secret-looking text");
  });

  test("saves and clears an integer TTL threshold with validation and pending feedback", async ({
    page,
  }) => {
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });
    const threshold = page.getByLabel("Warn when remaining TTL is at or below");
    const saveButton = page.getByRole("button", { name: "Save threshold" });

    await threshold.fill("1.5");
    await saveButton.click();
    await expect(page.getByText("Enter a whole number from 0 to 1,000,000 ledgers.")).toBeVisible();
    expect(
      (await fixtureCalls(page)).some(
        (call) => call.functionName === "contract_ops/mutation:updateWarningSettings",
      ),
    ).toBe(false);

    await threshold.fill("0");
    await saveButton.focus();
    await page.keyboard.press("Enter");
    const mutationName = "contract_ops/mutation:updateWarningSettings";
    await expect
      .poll(async () =>
        (await fixtureCalls(page)).some((call) => call.functionName === mutationName),
      )
      .toBe(true);
    await expect(page.getByRole("status")).toContainText("Saving threshold");
    await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await expect.poll(async () => fixtureCallCount(page, mutationName)).toBe(1);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), mutationName);
    await expect(page.getByText("Current setting: 0 ledgers.")).toBeVisible();
    await expect(page.getByRole("status")).toContainText("threshold saved");

    await threshold.fill("1000001");
    await saveButton.click();
    await expect(page.getByText("Enter a whole number from 0 to 1,000,000 ledgers.")).toBeVisible();
    await expect.poll(async () => fixtureCallCount(page, mutationName)).toBe(1);

    await threshold.fill("1000000");
    await saveButton.click();
    await expect.poll(async () => fixtureCallCount(page, mutationName)).toBe(2);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), mutationName);
    await expect(page.getByText("Current setting: 1,000,000 ledgers.")).toBeVisible();

    await page.goto("/dashboard");
    await page.goto(ownerProjectUrl);
    await expect(page.getByLabel("Warn when remaining TTL is at or below")).toHaveValue("1000000");

    await page.getByRole("button", { name: "Clear threshold" }).click();
    await expect.poll(async () => fixtureCallCount(page, mutationName)).toBe(1);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), mutationName);
    await expect(page.getByText("Current setting: disabled.")).toBeVisible();
  });

  test("keeps a rejected threshold draft available for retry", async ({ page }) => {
    await gotoContractOps(page, {
      session: "editor",
      projectId: "project-gas-owner",
      scenario: "contractops-policy-denial",
    });
    const threshold = page.getByLabel("Warn when remaining TTL is at or below");
    await threshold.fill("1200");
    await page.getByRole("button", { name: "Save threshold" }).click();
    const mutationName = "contract_ops/mutation:updateWarningSettings";
    await expect.poll(async () => fixtureCallCount(page, mutationName)).toBe(1);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), mutationName);
    await expect(
      page.getByText("The threshold could not be saved. Check your project access and try again."),
    ).toBeVisible();
    await expect(threshold).toHaveValue("1200");

    await page.evaluate(() =>
      window.__veloGasE2E?.configure({ session: "editor", scenario: "default" }),
    );
    await page.getByRole("button", { name: "Save threshold" }).click();
    await expect.poll(async () => fixtureCallCount(page, mutationName)).toBe(1);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), mutationName);
    await expect(page.getByText("Current setting: 1,200 ledgers.")).toBeVisible();
  });

  test("lets editors track an active Registry link and reports a shared cooldown", async ({
    page,
  }) => {
    await gotoContractOps(page, { session: "editor", projectId: "project-gas-owner" });
    const selector = page.getByLabel("Active Registry link");
    await expect(selector.locator("option")).toHaveCount(1);
    await expect(selector.locator("option").first()).toHaveAttribute(
      "value",
      "project-contract-project-gas-owner-active",
    );

    await selector.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const actionName = "contract_ops/action:startTracking";
    await expect
      .poll(
        async () =>
          (await fixtureCalls(page)).filter((call) => call.functionName === actionName).length,
      )
      .toBe(1);
    await expect
      .poll(
        async () =>
          (await fixtureCalls(page)).find((call) => call.functionName === actionName)?.args,
      )
      .toMatchObject({
        projectId: "project-gas-owner",
        projectContractId: "project-contract-project-gas-owner-active",
      });
    await page.evaluate(
      (name) => window.__veloGasE2E?.resolveNext(name, { status: "cooldown", retryAfterMs: 4_200 }),
      actionName,
    );
    await expect(page.getByRole("status")).toContainText("Please wait 5 seconds");
  });

  test("supports the tracking lifecycle by keyboard and retains historical TTL values", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await gotoContractOps(page, {
      session: "owner",
      projectId: "project-gas-owner",
      scenario: "contractops-lifecycle",
    });
    const selector = page.getByLabel("Active Registry link");
    await selector.focus();
    await page.keyboard.press("Tab");
    const trackButton = page.getByRole("button", { name: "Track contract" });
    await expect(trackButton).toBeFocused();
    await page.keyboard.press("Enter");

    const startName = "contract_ops/action:startTracking";
    await expect
      .poll(async () => (await fixtureCalls(page)).some((call) => call.functionName === startName))
      .toBe(true);
    await expect(page.getByRole("button", { name: "Working…" })).toBeDisabled();
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), startName);
    const tracker = page
      .getByRole("list", { name: "Tracked Testnet contracts" })
      .getByRole("listitem");
    await expect(tracker).toHaveCount(1);
    const instance = tracker.getByRole("region", { name: "Contract instance" });
    const code = tracker.getByRole("region", { name: "WASM code" });
    await expect(tracker.getByText("Low TTL warning")).toHaveCount(0);
    await expect(instance.getByText("Live at last read")).toBeVisible();
    await expect(code.getByText("Live at last read")).toBeVisible();

    const threshold = page.getByLabel("Warn when remaining TTL is at or below");
    await threshold.fill("500");
    await page.getByRole("button", { name: "Save threshold" }).click();
    const settingsMutation = "contract_ops/mutation:updateWarningSettings";
    await expect.poll(async () => fixtureCallCount(page, settingsMutation)).toBe(1);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), settingsMutation);
    await expect(tracker.getByText("Threshold evaluation pending")).toBeVisible();
    await expect(tracker.getByText("Low TTL warning")).toHaveCount(0);

    const refreshButton = tracker.getByRole("button", { name: "Refresh" });
    await refreshButton.focus();
    await page.keyboard.press("Enter");
    const refreshName = "contract_ops/action:refresh";
    await expect
      .poll(
        async () =>
          (await fixtureCalls(page)).filter((call) => call.functionName === refreshName).length,
      )
      .toBe(1);
    await expect(refreshButton).toBeDisabled();
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), refreshName);
    await expect(instance.getByText("Live at last read")).toBeVisible();
    await expect(tracker.getByText("Threshold evaluation pending")).toHaveCount(0);
    await expect(instance.getByText("Low TTL warning")).toHaveCount(1);
    await expect(code.getByText("Low TTL warning")).toHaveCount(0);
    await refreshButton.focus();
    await page.keyboard.press("Enter");
    await expect
      .poll(
        async () =>
          (await fixtureCalls(page)).filter((call) => call.functionName === refreshName).length,
      )
      .toBe(2);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), refreshName);
    await expect(instance.getByText("Low TTL warning")).toHaveCount(1);
    await expect(code.getByText("Low TTL warning")).toHaveCount(0);
    const instanceTimestamp = await instance.locator("time").textContent();
    const codeTimestamp = await code.locator("time").textContent();

    await refreshButton.focus();
    await page.keyboard.press("Enter");
    await expect
      .poll(
        async () =>
          (await fixtureCalls(page)).filter((call) => call.functionName === refreshName).length,
      )
      .toBe(3);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), refreshName);
    await expect(tracker.getByText("Latest TTL read unavailable")).toBeVisible();
    await expect(instance.getByText("Unknown")).toBeVisible();
    await expect(code.getByText("Unknown")).toBeVisible();
    await expect(instance.getByText("Last known reading.")).toBeVisible();
    await expect(code.getByText("Last known reading.")).toBeVisible();
    expect(await instance.locator("time").textContent()).toBe(instanceTimestamp);
    expect(await code.locator("time").textContent()).toBe(codeTimestamp);

    const untrackTrigger = tracker.getByRole("button", { name: /Untrack contract/ });
    await untrackTrigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("alertdialog");
    const cancelButton = dialog.getByRole("button", { name: "Cancel" });
    await expect(dialog).toContainText("official Registry link remains active");
    await expect(cancelButton).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(untrackTrigger).toBeFocused();
    expect(
      (await fixtureCalls(page)).some(
        (call) => call.functionName === "contract_ops/mutation:stopTracking",
      ),
    ).toBe(false);

    await page.keyboard.press("Enter");
    await expect(cancelButton).toBeFocused();
    await page.keyboard.press("Tab");
    const confirmButton = dialog.getByRole("button", { name: "Untrack contract" });
    await expect(confirmButton).toBeFocused();
    await page.keyboard.press("Enter");
    const mutationName = "contract_ops/mutation:stopTracking";
    await expect
      .poll(async () =>
        (await fixtureCalls(page)).some((call) => call.functionName === mutationName),
      )
      .toBe(true);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), mutationName);
    await expect(tracker).toHaveCount(0);
    await expect(
      page.getByText(/Contract untracked\..*official Registry link remains active/),
    ).toBeVisible();
    await expect(selector.locator("option")).toHaveCount(1);
  });

  test("shows separate TTL observations and marks them stale without another read", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-09-16T12:00:00.000Z") });
    await page.setViewportSize({ width: 360, height: 800 });
    await gotoContractOps(
      page,
      { session: "viewer", projectId: "project-gas-member" },
      memberProjectUrl,
    );

    const instance = page.getByRole("region", { name: "Contract instance" }).first();
    const code = page.getByRole("region", { name: "WASM code" }).first();
    await expect(instance.getByText("Live at last read")).toBeVisible();
    await expect(code.getByText("Live at last read")).toBeVisible();
    await expect(instance.getByText("1,010,000")).toBeVisible();
    await expect(page.getByText("Low TTL warning")).toHaveCount(2);
    await expect(instance.getByText("1,000,000")).toBeVisible();
    await expect(instance.getByText("10,000", { exact: true })).toBeVisible();
    await expect(
      instance.getByText("Sep 16, 2026, 12:00:00 PM UTC", { exact: true }),
    ).toBeVisible();

    const trackerReadsBeforeExpiry = (await fixtureCalls(page)).filter(
      (call) => call.functionName === "contract_ops/query:listByProject",
    ).length;
    await page.clock.fastForward(5 * 60 * 1_000);
    await expect(instance.getByText("Stale")).toBeVisible();
    await expect(page.getByText("Low TTL warning")).toHaveCount(0);
    await expect(instance.getByText("Last known reading.")).toBeVisible();
    const trackerReadsAfterExpiry = (await fixtureCalls(page)).filter(
      (call) => call.functionName === "contract_ops/query:listByProject",
    ).length;
    expect(trackerReadsAfterExpiry).toBe(trackerReadsBeforeExpiry);
  });

  test("shows pending evaluation and hides warnings for inactive Registry links", async ({
    page,
  }) => {
    await gotoContractOps(page, { session: "owner", projectId: "project-gas-owner" });
    await page.getByLabel("Warn when remaining TTL is at or below").fill("20000");
    await page.getByRole("button", { name: "Save threshold" }).click();
    const settingsMutation = "contract_ops/mutation:updateWarningSettings";
    await expect.poll(async () => fixtureCallCount(page, settingsMutation)).toBe(1);
    await page.evaluate((name) => window.__veloGasE2E?.resolveNext(name), settingsMutation);
    const trackers = page
      .getByRole("list", { name: "Tracked Testnet contracts" })
      .getByRole("listitem");

    await expect(trackers.nth(1)).toContainText("Threshold evaluation pending");
    await expect(trackers.nth(2)).toContainText("Registry link unavailable");
    await expect(trackers.nth(2).getByText("Unknown")).toHaveCount(2);
    await expect(trackers.nth(2).getByText("Low TTL warning")).toHaveCount(0);
  });

  test("shows an empty state only after the authorized tracker read completes", async ({
    page,
  }) => {
    await gotoContractOps(page, {
      session: "editor",
      projectId: "project-gas-owner",
      scenario: "contractops-empty",
    });

    await expect(page.getByRole("heading", { name: "No tracked contracts" })).toBeVisible();
    expect(
      (await fixtureCalls(page)).some(
        (call) => call.functionName === "contract_ops/query:listByProject",
      ),
    ).toBe(true);
  });

  test("hides tracker reads for inaccessible projects", async ({ page }) => {
    await gotoContractOps(
      page,
      { session: "nonmember", projectId: "project-gas-member" },
      memberProjectUrl,
    );

    await expect(page.getByRole("heading", { name: "Project unavailable" })).toBeVisible();
    await page.getByRole("button", { name: "Observe", exact: true }).click();
    const contractOpsItem = page
      .locator('[aria-disabled="true"]')
      .filter({ hasText: "ContractOps" });
    await expect(contractOpsItem).toHaveAttribute("aria-disabled", "true");
    await expect(contractOpsItem).not.toHaveAttribute("href");
    const calls = await fixtureCalls(page);
    expect(calls.some((call) => call.functionName === "contract_ops/query:listByProject")).toBe(
      false,
    );
  });

  test("sends disconnected visitors through the existing login flow", async ({ page }) => {
    await gotoContractOps(page, { session: "disconnected", projectId: "project-gas-owner" });

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "Connect to Console" })).toBeVisible();
    expect(
      (await fixtureCalls(page)).some(
        (call) => call.functionName === "contract_ops/query:listByProject",
      ),
    ).toBe(false);
  });

  test("recovers from a tracker read failure without exposing provider details", async ({
    page,
  }) => {
    await gotoContractOps(page, {
      session: "owner",
      projectId: "project-gas-owner",
      scenario: "contractops-read-error",
    });

    await expect(page.getByRole("heading", { name: "ContractOps unavailable" })).toBeVisible();
    await expect(page.getByText("fixture tracker provider failure")).toHaveCount(0);
    await page.evaluate((key) => {
      const current = JSON.parse(window.localStorage.getItem(key) ?? "{}");
      window.localStorage.setItem(key, JSON.stringify({ ...current, scenario: "default" }));
      window.__veloGasE2E?.configure({ session: "owner", scenario: "default" });
    }, FIXTURE_STORAGE_KEY);
    await page.getByRole("button", { name: "Retry" }).click();

    await expect(page.getByRole("heading", { name: "Tracked contracts" })).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Tracked Testnet contracts" }).getByRole("listitem"),
    ).toHaveCount(20);
  });

  test("clears prior tracker rows when the project route changes", async ({ page }) => {
    await gotoContractOps(page, { session: "settings-owner", projectId: "project-gas-owner" });
    await expect(
      page.getByRole("list", { name: "Tracked Testnet contracts" }).getByRole("listitem"),
    ).toHaveCount(20);
    await page.evaluate(() => {
      window.__veloGasE2E?.configure({ session: "viewer", projectId: "project-gas-member" });
    });
    await page.goto(memberProjectUrl);
    await expect(page.getByText("Member-only Gas Project")).toBeVisible();
    await expect(
      page.getByText("Warn when remaining TTL is at or below 20,000 ledgers."),
    ).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Tracked Testnet contracts" }).getByRole("listitem"),
    ).toHaveCount(2);
  });
});
