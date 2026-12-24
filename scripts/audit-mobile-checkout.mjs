import assert from "node:assert/strict";

// Run only in the isolated browser suite. Intercept the menu and every
// checkout call, including unexpected POSTs. Never follow a payment link.
export async function auditMobileCheckout(page) {
  const origin = "http://127.0.0.1:4173";
  const brandId = "skorch-burgers";
  const itemId = "skorch-burgers-beef-smash-deck-the-ace";
  const actions = [];
  const claimKey = "00000000-0000-4000-8000-000000000003";
  const attemptId = "00000000-0000-4000-8000-000000000004";
  const quoteId = "00000000-0000-4000-8000-000000000002";
  const guest = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Test Guest",
    phone: "+447700900123",
    email: null,
  };
  const serverNow = "2026-12-23T18:00:00Z";
  const openingOffer = { status: "inactive", serverNow };
  const status = {
    available: true,
    tradingControls: true,
    openingOffer,
    fulfilments: ["pickup", "curbside"],
    kitchen: { state: "online", collectionEstimateMinutes: 25 },
    guestCheckout: { eligible: true, session: null },
  };
  const menu = (route) =>
    route.fulfill({
      json: {
        available: true,
        checkedAt: serverNow,
        items: [
          {
            sku: itemId,
            name: "The Ace",
            description: null,
            pricePence: 399,
            options: {},
            replacementPricePence: null,
          },
        ],
      },
    });
  const checkout = (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: status });
    const { action } = request.postDataJSON();
    actions.push(action);
    if (action === "counter_recover") {
      assert.deepEqual(request.postDataJSON(), { action, claimKey, quoteId, attemptId });
      return route.fulfill({ json: { state: "retry" } });
    }
    if (action === "guest") {
      status.guestCheckout.session = guest;
      return route.fulfill({ json: { guestCheckout: status.guestCheckout } });
    }
    if (action === "quote")
      return route.fulfill({
        json: {
          quote: {
            quoteId: "00000000-0000-4000-8000-000000000002",
            grossPence: 399,
            discountPence: 0,
            totalPence: 399,
            collectionEstimateMinutes: 25,
            openingOffer,
            lines: [
              {
                lineId: "line-1",
                parentLineId: null,
                name: "The Ace",
                quantity: 1,
                base_unit_pence: 399,
                unit_pence: 399,
                line_pence: 399,
                modifiers: [],
                attachment: null,
              },
            ],
            packingPlan: {
              separateBags: false,
              cutleryRequested: false,
              bagCount: 1,
              bags: [{ number: 1, allocations: [{ lineId: "line-1", quantity: 1 }] }],
            },
          },
        },
      });
    return route.abort();
  };
  const menuUrl = origin + "/api/public/menu",
    checkoutUrl = origin + "/api/checkout";
  await page.route(menuUrl, menu);
  await page.route(checkoutUrl, checkout);
  try {
    await page.evaluate(
      ({ brandId, itemId }) => {
        const basket = JSON.stringify({
          version: 1,
          picks: [{ brandId, itemId, quantity: 1, selections: {} }],
        });
        sessionStorage.setItem("mealdeck-checkout-picks-v1", basket);
        sessionStorage.setItem(
          "mealdeck-checkout-basket-timed-v2",
          JSON.stringify({
            version: 2,
            basket,
            batches: [
              {
                key: JSON.stringify([brandId, itemId, []]),
                entries: [{ quantity: 1, expiresAt: Date.now() + 1200000 }],
              },
            ],
          }),
        );
        sessionStorage.setItem("mealdeck-checkout-fulfilment-v1", "pickup");
        sessionStorage.setItem("mealdeck-checkout-mode-v1", "guest");
        sessionStorage.removeItem("mealdeck-slot-v1");
      },
      { brandId, itemId },
    );
    await page.goto(origin + "/checkout", { waitUntil: "domcontentloaded" });
    const nav = page.getByRole("navigation", { name: "Checkout shortcuts" });
    await nav.getByRole("button", { name: "Your details" }).click({ timeout: 12000 });
    assert.equal(await page.evaluate(() => document.activeElement.id), "checkout-details");
    const fields = page.locator("#checkout-details");
    await fields.locator('[autocomplete="name"]').fill(guest.name);
    await fields.locator('[autocomplete="tel"]').fill(guest.phone);
    assert.equal(await nav.isVisible(), false);
    await fields.getByRole("button", { name: "Save guest details" }).click();
    await page.locator("#checkout-packing").waitFor({ state: "visible" });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await nav.getByRole("button", { name: "Review basket" }).click({ timeout: 6000 });
    assert.equal(await page.evaluate(() => document.activeElement.id), "checkout-basket");
    await page.getByRole("button", { name: "Review final total" }).click();
    const pay = page.getByRole("button", { name: /Confirm & pay £3.99/ });
    await pay.waitFor({ state: "visible", timeout: 6000 });
    assert.ok(await pay.isDisabled());
    await page.locator(".md-checkout-review-ack input").check();
    assert.ok(await pay.isEnabled());
    assert.equal(await nav.isVisible(), false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(actions, ["guest", "quote"]);

    // Simulate a new page after a lost response with a saved claim and
    // attempt. Recovery may check that attempt, never start a second sale.
    await page.evaluate(
      ({ claimKey, attemptId, quoteId }) => {
        const key = "mealdeck-checkout-basket-timed-v2";
        sessionStorage.setItem(
          key,
          JSON.stringify({ ...JSON.parse(sessionStorage.getItem(key)), claimKey }),
        );
        sessionStorage.setItem(
          "md-counter-payment:" + claimKey,
          JSON.stringify({ mode: "guest", quoteId, attemptId }),
        );
      },
      { claimKey, attemptId, quoteId },
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    const recovery = page.getByRole("region", { name: "Counter payment recovery" });
    await recovery.getByRole("button", { name: "Check original order" }).click({ timeout: 12000 });
    await recovery.getByText(/No order was found yet/).waitFor({ timeout: 6000 });
    assert.equal(await nav.count(), 0);
    assert.equal(
      await page.getByRole("button", { name: /Review final total|Confirm & pay/ }).count(),
      0,
    );
    assert.deepEqual(actions, ["guest", "quote", "counter_recover"]);
  } finally {
    await page.unroute(menuUrl, menu);
    await page.unroute(checkoutUrl, checkout);
  }
}
