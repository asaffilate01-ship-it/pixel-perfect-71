import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// A disposable page with no live kitchen, device pairing, checkout or print jobs.
export async function auditOrderDevices(context, origin) {
  assert.equal(origin, "http://127.0.0.1:4173");
  const page = await context.newPage();
  const errors = [];
  const now = "2026-12-23T18:00:00Z";
  const items = [
    ["moktl-mocktail-lounge-virgin-mojito", "Virgin Mojito"],
    ["tavo-chicken-desserts-oreo-milkcake", "Oreo Milkcake"],
  ].map(([sku, name]) => ({
    sku,
    name,
    description: null,
    pricePence: 399,
    options: {},
    replacementPricePence: null,
  }));
  const button = (name) => page.getByRole("button", { name });
  const visible = (locator) => locator.waitFor({ state: "visible" });
  const sizes = [
    [320, 568],
    [390, 844],
    [768, 1024],
    [1024, 600],
    [1180, 820],
    [1440, 900],
  ];
  async function resize(width, height, label) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 1, label + " overflow at " + width + ": " + overflow);
  }
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.name + " " + error.message.slice(0, 110)));
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(() => {
    localStorage.setItem(
      "mealdeck-cookie-consent-v1",
      JSON.stringify({
        analytics: false,
        marketing: false,
        version: 1,
        savedAt: new Date().toISOString(),
      }),
    );
  });
  const fixture = await readFile(
    new URL("../tests/fixtures/kds-layout/__kds-layout-qa.html", import.meta.url),
    "utf8",
  );
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/__kds-layout-qa.html")
      return route.fulfill({ contentType: "text/html", body: fixture });
    if (url.pathname === "/api/public/menu")
      return route.fulfill({ json: { available: true, checkedAt: now, items } });
    if (url.pathname === "/api/checkout")
      return route.fulfill({
        json: {
          available: true,
          tradingControls: true,
          fulfilments: ["pickup", "curbside"],
          openingOffer: { serverNow: now },
          kitchen: { state: "online", collectionEstimateMinutes: 25 },
        },
      });
    if (url.pathname === "/api/counter") return route.fulfill({ json: { ok: true } });
    if (request.method() !== "GET" || url.pathname.startsWith("/api/"))
      return route.fulfill({ json: {} });
    return route.continue();
  });
  try {
    await page.goto(origin + "/kiosk");
    await button(/Touch to order/).click();
    const search = page.getByRole("searchbox", { name: "Search all menus" });
    const dishes = page.locator(".mdk-grid button");
    await visible(dishes.first());
    for (const [w, h] of sizes) await resize(w, h, "Kiosk");
    assert.equal(await dishes.count(), 1);
    await page.getByLabel("Category").selectOption({ index: 1 });
    await page.getByLabel("Show unavailable").check();
    await visible(page.locator(".mdk-grid button:disabled").first());
    await page.getByLabel("Show unavailable").uncheck();
    await page.locator(".mdk-grid button:disabled").first().waitFor({ state: "detached" });
    await search.fill("nonexistent dish");
    await visible(page.getByText(/No matches/));
    await button(/Clear filters/).click();
    await search.fill("virgin mojito");
    await dishes.filter({ hasText: "Virgin Mojito" }).click();
    await button(/Add to basket/).click();
    await button(/Review basket \(1\)/).click();
    await visible(page.getByRole("heading", { name: "Check your basket" }));
    for (const [w, h] of sizes) await resize(w, h, "Basket");
    await button(/Back to menu/).click();
    await button(/Review basket \(1\)/).click();
    await button(/Remove Virgin Mojito/).click();
    await visible(search);
    assert.equal(await button(/Review basket/).count(), 0);

    await page.goto(origin + "/__kds-layout-qa.html");
    const code = page.getByLabel("Collection code for order 9102");
    await code.fill("24");
    for (const [w, h] of sizes) {
      await resize(w, h, "Kitchen");
      assert.equal(await code.inputValue(), "24");
    }
    await button(/Remove earliest/).click();
    await page.getByLabel("Collection code for order 9101").waitFor({ state: "detached" });
    assert.equal(await code.inputValue(), "24");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
