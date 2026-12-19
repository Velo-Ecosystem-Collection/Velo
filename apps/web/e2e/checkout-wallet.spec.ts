import { expect, test } from "@playwright/test";
import { Keypair, Networks, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";

import type { Route } from "@playwright/test";

const checkoutPath = "/pay/checkout-wallet-fixture";
const horizon = "https://horizon-testnet.stellar.org";

declare global {
  interface Window {
    signCheckoutFixture: (xdr: string, payer: string) => Promise<string>;
  }
}

function shortAddress(address: string) {
  return `${address.slice(0, 6)}...${address.slice(-6)}`;
}

test("a buyer can change wallets after preflight fails and only the new wallet signs", async ({
  page,
}) => {
  const firstAddress = Keypair.random().publicKey();
  const replacement = Keypair.random();
  const secondAddress = replacement.publicKey();
  let signingRequests = 0;
  let submissionRequests = 0;
  let signedHash = "";

  await page.exposeFunction("signCheckoutFixture", (unsignedXdr: string, payer: string) => {
    signingRequests++;
    const transaction = TransactionBuilder.fromXDR(unsignedXdr, Networks.TESTNET);
    if (!(transaction instanceof Transaction)) throw new Error("Expected a classic payment");
    expect(payer).toBe(secondAddress);
    expect(transaction.source).toBe(secondAddress);
    transaction.sign(replacement);
    signedHash = transaction.hash().toString("hex");
    return transaction.toXDR();
  });
  await page.addInitScript(
    ({ firstAddress, testnet }) => {
      const getAddress = async () => ({
        address: localStorage.getItem("checkout-fixture-active-account") ?? firstAddress,
      });
      window.noir = {
        stellar: {
          isNoir: true,
          isConnected: async () => ({ isConnected: true }),
          isAllowed: async () => ({ isAllowed: true }),
          requestAccess: getAddress,
          getAddress,
          getNetwork: async () => ({ network: "Testnet", networkPassphrase: testnet }),
          signTransaction: async (xdr, options) => {
            const { address } = await getAddress();
            if (options?.address !== address || options.networkPassphrase !== testnet) {
              throw new Error("Checkout requested the wrong signer or network");
            }
            return {
              signedTxXdr: await window.signCheckoutFixture(xdr, address),
              signerAddress: address,
            };
          },
          signAuthEntry: async () => {
            throw new Error("Unexpected authorization-entry request");
          },
          signMessage: async () => {
            throw new Error("Unexpected message request");
          },
        },
      };
    },
    { firstAddress, testnet: Networks.TESTNET },
  );

  await page.route(`${horizon}/accounts/*`, (route) => {
    const address = new URL(route.request().url()).pathname.split("/").at(-1);
    return route.fulfill({
      json: {
        account_id: address,
        sequence: "100",
        data_attr: {},
        balances: [{ asset_type: "native", balance: address === firstAddress ? "1" : "100" }],
      },
    });
  });
  let pendingSubmission: Route | undefined;
  await page.route(`${horizon}/transactions`, (route) => {
    submissionRequests++;
    pendingSubmission = route;
  });

  await page.goto(checkoutPath);
  const connect = page.getByRole("button", { name: "Connect Stellar Wallet" });
  const change = page.getByRole("button", { name: "Change wallet" });
  const pay = page.getByRole("button", { name: "Pay 10.00 XLM" });
  const noir = page.getByText("Noir", { exact: true });
  const alert = page.locator("#velo-checkout-root").getByRole("alert");

  await expect(change).toHaveCount(0);
  await connect.click();
  await noir.click();
  await expect(page.getByText(shortAddress(firstAddress))).toBeVisible();
  await pay.click();
  await expect(alert).toContainText("does not have enough XLM");
  expect(signingRequests).toBe(0);
  expect(submissionRequests).toBe(0);

  await change.press("Enter");
  await expect(noir).toBeVisible();
  await expect(pay).toHaveCount(0);
  await page
    .locator(".stellar-wallets-kit > div")
    .first()
    .click({ position: { x: 5, y: 5 } });
  await expect(connect).toBeEnabled();
  await expect(page.getByText(shortAddress(firstAddress))).toHaveCount(0);
  await expect(alert).toHaveCount(0);

  await connect.click();
  await noir.click();
  await expect(page.getByText(shortAddress(firstAddress))).toBeVisible();
  await change.click();
  await page.evaluate(
    (address) => localStorage.setItem("checkout-fixture-active-account", address),
    secondAddress,
  );
  await noir.click();
  await expect(page.getByText(shortAddress(secondAddress))).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${checkoutPath}$`));

  const report = "transactions/mutation:reportSubmitted";
  await pay.click();
  await expect.poll(() => submissionRequests).toBe(1);
  await expect(change).toBeDisabled();
  if (!pendingSubmission) throw new Error("Expected a pending Horizon submission");
  await pendingSubmission.fulfill({ status: 504, json: { title: "Gateway Timeout" } });
  await expect(page.getByText("Payment Processing", { exact: true })).toBeVisible();
  await expect(change).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        (name) =>
          window.__veloGasE2E
            ?.getCalls()
            .find((call) => call.kind === "mutation" && call.functionName === name)?.args,
        report,
      ),
    )
    .toMatchObject({ payerAddress: secondAddress, hash: signedHash });
  await page.evaluate((name) => window.__veloGasE2E?.rejectNext(name), report);
  await expect(alert).toContainText("Contact the merchant before paying again");
  await expect(change).toHaveCount(0);
  await expect(pay).toHaveCount(0);
  expect(signingRequests).toBe(1);
});
