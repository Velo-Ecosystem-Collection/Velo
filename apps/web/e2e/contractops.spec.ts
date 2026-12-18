import { expect, test, type Page } from "@playwright/test";

import type { GasFixtureBrowserApi, GasFixtureConfig } from "./fixtures/store";

const FIXTURE_STORAGE_KEY = "velo:e2e:gas-fixture";
const ownerProjectUrl = "/projects/project-gas-owner/contractops";
const memberProjectUrl = "/projects/project-gas-member/contractops";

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

test.describe("ContractOps project route", () => {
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
      page.getByRole("list", { name: "Tracked Testnet contracts" }).getByRole("listitem"),
    ).toHaveCount(2);
  });
});
