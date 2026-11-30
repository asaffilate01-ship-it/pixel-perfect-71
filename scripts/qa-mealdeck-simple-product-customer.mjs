/** Real customer/group components against the isolated publication fixture only. */
import assert from "node:assert/strict";

const basketKey = "mealdeck-launch-picks-v1";
const staticSku = "tavo-chicken-desserts-biscoff-milkcake";
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function visible(locators) {
  for (const locator of await locators.all()) if (await locator.isVisible()) return locator;
  throw new Error("Expected a visible fixture control.");
}
async function waitFor(condition, message) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.fail(message);
}
async function storedBasket(page) {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    if (!raw) return { raw: null, picks: [], batches: [] };
    const timed = JSON.parse(raw);
    return { raw, picks: JSON.parse(timed.basket).picks, batches: timed.batches };
  }, basketKey);
}
async function chooseBrand(page, id) {
  const select = page.getByRole("combobox", { name: "Choose menu brand", exact: true });
  if (await select.isVisible()) await select.selectOption(id);
  else await page.locator(`#launch-brand-selector a[href^="/menus/${id}"]`).click();
}
async function openBasket(page) {
  const trigger = await visible(page.getByRole("button", { name: /^View basket,/ }));
  await trigger.scrollIntoViewIfNeeded();
  await waitFor(
    () =>
      trigger.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          bounds.left + bounds.width / 2,
          bounds.top + bounds.height / 2,
        );
        return !!hit && (hit === element || element.contains(hit));
      }),
    "The visible basket control must receive pointer input without an overlapping header.",
  );
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible" });
  return dialog;
}
async function refresh(page) {
  await page.getByRole("button", { name: "Refresh customer menu fixture", exact: true }).click();
  // External controls sit above the real page; restore its normal header position
  // before testing fixed navigation, as on the production customer route.
  const customer = page.locator(".lm-shell");
  if (await customer.count())
    await customer.evaluate((element) =>
      element.scrollIntoView({ block: "start", behavior: "instant" }),
    );
}
async function verifyGroupBrandKeyboard(page, group) {
  const navigation = group.getByRole("navigation", { name: "Choose a menu", exact: true });
  const buttons = await navigation.getByRole("button").all();
  assert.equal(buttons.length, 5);
  await buttons[0].focus();
  for (const [index, button] of buttons.entries()) {
    if (index) await page.keyboard.press("Tab");
    assert.equal(await button.evaluate((element) => document.activeElement === element), true);
    await waitFor(
      async () => {
        const bounds = await button.boundingBox();
        return (
          !!bounds && bounds.x >= -1 && bounds.x + bounds.width <= page.viewportSize().width + 1
        );
      },
      "Tab navigation must scroll " + (await button.innerText()) + " fully into view.",
    );
  }
}

/** The parent runner owns browser creation, all eight profiles, isolation and final console checks. */
export async function exercisePublishedCustomer(page, { inspect, profile }) {
  const initial = await page.evaluate(() => window.__menuPublicationFixture.publicSnapshot());
  const product = initial.items.find((item) => item.publication?.kind === "simple");
  assert.ok(
    product,
    "Ops must explicitly publish a reviewed fixture product before consumer checks.",
  );
  assert.ok(
    initial.items.some((item) => item.sku === staticSku),
    "Include the approved static mixed-basket baseline.",
  );
  const name = product.name;
  const brandId = product.publication.brandId;
  await page.getByRole("button", { name: "Open customer menu", exact: true }).click();
  await page.getByRole("region", { name: "Synthetic customer controls" }).waitFor();
  const pickup = page.getByRole("button", { name: "Pickup Collect at the counter", exact: true });
  if (await pickup.isVisible()) await pickup.click();
  const asap = page.getByRole("button", {
    name: "As soon as possible Continue to the menus",
    exact: true,
  });
  if (await asap.isVisible()) await asap.click();
  await chooseBrand(page, brandId);
  const brandName = (
    await page.locator(`#launch-brand-selector a[href^="/menus/${brandId}"] span`).textContent()
  ).trim();
  const add = () =>
    page.getByRole("button", {
      name: new RegExp("^Add " + escape(name) + " from .+choose options$"),
    });
  await waitFor(
    async () => (await add().count()) === 1 && (await add().isEnabled()),
    "A published simple product must become selectable.",
  );
  assert.equal(
    await page.getByAltText("All food is halal", { exact: true }).count(),
    0,
    "A new simple product must not inherit an unverified dietary claim.",
  );
  assert.match(await add().textContent(), /Standalone product/);
  assert.match(
    await page.locator(".lm-brand-heading").textContent(),
    /Read each product’s description and food information/,
  );
  assert.doesNotMatch(
    await page.locator(".lm-brand-heading").textContent(),
    /Each main includes|Make it a meal/,
  );
  const searches = page.getByRole("searchbox");
  if (!(await Promise.all((await searches.all()).map((input) => input.isVisible()))).some(Boolean))
    await page.getByRole("button", { name: "Search all menus", exact: true }).click();
  const search = await visible(searches);
  await search.fill(name);
  assert.equal(await add().count(), 1, "The real search must discover the new product.");
  await search.fill("");
  await page.getByRole("button", { name: "Save " + name + " to favourites", exact: true }).click();
  await add().click();
  await waitFor(
    async () => (await storedBasket(page)).picks.some((pick) => pick.itemId === product.sku),
    "Quick add must persist the real simple pick.",
  );
  await chooseBrand(page, "tavo-chicken");
  await page.getByRole("button", { name: /^Add Biscoff Milkcake from .+choose options$/ }).click();
  await waitFor(
    async () => (await storedBasket(page)).picks.length === 2,
    "Static and simple products must coexist.",
  );
  await inspect(page, "customer-published-discovery");
  let dialog = await openBasket(page);
  await dialog
    .getByRole("button", { name: new RegExp("^Edit " + escape(name) + " from ") })
    .click();
  await dialog.getByRole("button", { name: "Increase " + name, exact: true }).click();
  assert.equal(await dialog.getByText("Standalone product", { exact: true }).count(), 1);
  await inspect(page, "customer-simple-edit");
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  await waitFor(
    async () =>
      (await storedBasket(page)).picks.find((pick) => pick.itemId === product.sku)?.quantity === 2,
    "Editing must update the simple pick.",
  );
  const saved = await storedBasket(page);
  assert.equal(saved.picks.length, 2);
  assert.equal(saved.picks.find((pick) => pick.itemId === staticSku)?.quantity, 1);
  assert.ok(
    saved.batches.every((batch) => batch.entries.every((entry) => entry.expiresAt > Date.now())),
  );
  await page.keyboard.press("Escape");
  await page.reload();
  await page.getByRole("region", { name: "Synthetic customer controls" }).waitFor();
  await waitFor(
    async () => (await storedBasket(page)).raw === saved.raw,
    "Reload must preserve the exact mixed basket and expiry batches.",
  );
  dialog = await openBasket(page);
  assert.equal(await dialog.getByRole("heading", { name, exact: true }).count(), 1);
  assert.equal(
    await dialog.getByRole("heading", { name: "Biscoff Milkcake", exact: true }).count(),
    1,
  );
  await inspect(page, "customer-mixed-reload");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__menuPublicationFixture.withdrawProduct());
  await refresh(page);
  await waitFor(
    async () => (await page.locator(".lm-dish").filter({ hasText: name }).count()) === 0,
    "Withdrawal must remove new discovery immediately after a fresh read.",
  );
  dialog = await openBasket(page);
  await dialog.getByRole("heading", { name: "2 × Saved item unavailable", exact: true }).waitFor();
  assert.equal(
    (await storedBasket(page)).raw,
    saved.raw,
    "A current-menu change must not erase the saved basket.",
  );
  await inspect(page, "customer-withdrawn-removal");
  await dialog.getByRole("button", { name: /^Remove unavailable selection / }).click();
  await waitFor(
    async () => (await storedBasket(page)).picks.length === 1,
    "The unavailable item must be removable.",
  );
  assert.equal((await storedBasket(page)).picks[0].itemId, staticSku);
  assert.match(
    await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""),
    /Remove Biscoff Milkcake/,
    "Removal must restore focus to the next real selection.",
  );
  await page.keyboard.press("Escape");
  const details = page.locator(".lm-favourites details");
  if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
  await page
    .getByRole("button", { name: "Remove Saved item unavailable from favourites", exact: true })
    .click();
  await page.evaluate(() => window.__menuPublicationFixture.reopenProduct());
  await refresh(page);
  await page.getByRole("button", { name: "Show group menu fixture", exact: true }).click();
  const group = page.getByRole("main", { name: "Synthetic group menu" });
  await group
    .getByRole("navigation", { name: "Choose a menu" })
    .getByRole("button", { name: brandName, exact: true })
    .click();
  const groupAdd = group.getByRole("button", {
    name: new RegExp("Add " + escape(name) + " to my group choices"),
  });
  await groupAdd.waitFor({ state: "visible" });
  await waitFor(
    () => groupAdd.isEnabled(),
    "Republished product must be selectable in the actual group menu.",
  );
  await groupAdd.click();
  await waitFor(
    async () =>
      (await page.getByLabel("Synthetic group quantity", { exact: true }).textContent()) === "1",
    "Group quick add must use the live catalogue.",
  );
  await group.getByRole("button", { name: "Edit " + name, exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Increase " + name, exact: true }).click();
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  await group.getByRole("button", { name: "Review & save", exact: true }).click();
  assert.equal(
    await page.getByLabel("Synthetic group quantity", { exact: true }).textContent(),
    "2",
  );
  assert.equal(
    await page.getByLabel("Synthetic group saved", { exact: true }).textContent(),
    "saved",
  );
  await verifyGroupBrandKeyboard(page, group);
  await inspect(page, "group-simple-edit");
  await page.evaluate(() => window.__menuPublicationFixture.withdrawProduct());
  await refresh(page);
  await group.getByText("2 × Saved item unavailable", { exact: true }).waitFor();
  await group.getByRole("button", { name: /^Remove unavailable selection / }).click();
  assert.equal(
    await page.getByLabel("Synthetic group quantity", { exact: true }).textContent(),
    "0",
  );
  await inspect(page, "group-withdrawn-removal");
  await page.evaluate(() => window.__menuPublicationFixture.reopenProduct());
  await page.getByRole("button", { name: "Open Operations", exact: true }).click();
  return {
    profile: profile.name,
    customerMixedReload: true,
    withdrawnRemoval: true,
    groupLiveChoices: true,
  };
}
