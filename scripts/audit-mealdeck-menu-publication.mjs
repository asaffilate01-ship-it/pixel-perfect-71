/** Actual staff/customer components against disposable local transport only. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { exercisePublishedCustomer } from "./qa-mealdeck-simple-product-customer.mjs";

const packages = process.env.MEALDECK_BROWSER_QA_PACKAGES;
if (!packages) throw new Error("Set MEALDECK_BROWSER_QA_PACKAGES to isolated browser tools.");
const require = createRequire(join(resolve(packages), "package.json"));
const { chromium, webkit } = require("playwright");
const axePath = require.resolve("axe-core/axe.min.js");
const output = resolve("menu-publication-qa-results");
await mkdir(output, { recursive: true });
const fixtureUrl =
  "http://127.0.0.1:4179/tests/fixtures/menu-publication/__menu-publication-qa.html";
const profiles = [
  { name: "small-mobile", width: 320, height: 568 },
  { name: "mobile", width: 390, height: 844 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
].filter(
  (value) =>
    !process.env.MEALDECK_BROWSER_QA_PROFILE ||
    value.name === process.env.MEALDECK_BROWSER_QA_PROFILE,
);
const engines = [
  ["chromium", chromium],
  ["webkit", webkit],
].filter(
  ([name]) =>
    !process.env.MEALDECK_BROWSER_QA_ENGINES ||
    process.env.MEALDECK_BROWSER_QA_ENGINES.split(",").includes(name),
);
assert.ok(profiles.length && engines.length, "Select supported viewport and engine names.");
const results = [];
async function waitFor(check, message) {
  const until = Date.now() + 12_000;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.fail(message);
}
await waitFor(async () => {
  try {
    return (await fetch(fixtureUrl)).ok;
  } catch {
    return false;
  }
}, "The isolated Vite fixture must be ready.");
async function inspect(page, phase) {
  // Radix exposes the dialog before its fade and zoom finish. Measure the
  // settled controls and text, including when the basket reopens after refresh.
  await page.locator('[role="dialog"][data-state="open"]').evaluateAll(async (dialogs) => {
    const opening = dialogs.flatMap((dialog) =>
      dialog
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === "running" &&
            Number.isFinite(animation.effect?.getComputedTiming().endTime),
        ),
    );
    await Promise.allSettled(opening.map((animation) => animation.finished));
  });
  const overflow = await page.evaluate(() =>
    [...document.querySelectorAll("main, section, button, fieldset, input, textarea, select")]
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        const brandStrip = element.closest(".md-room-brands");
        if (brandStrip && element !== brandStrip) {
          const bounds = brandStrip.getBoundingClientRect();
          const overflowX = getComputedStyle(brandStrip).overflowX;
          if (
            ["auto", "scroll"].includes(overflowX) &&
            bounds.left >= -1 &&
            bounds.right <= innerWidth + 1
          )
            return false;
        }
        return rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1);
      })
      .map((element) => ({
        tag: element.tagName,
        text: (element.textContent || element.getAttribute("aria-label") || "").slice(0, 100),
      })),
  );
  assert.deepEqual(overflow, [], phase + ": controls stay within the viewport");
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    true,
    phase + ": no horizontal page scroll",
  );
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async () =>
    (
      await window.axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
      })
    ).violations.map((entry) => ({
      id: entry.id,
      impact: entry.impact,
      nodes: entry.nodes.map((node) => node.target),
    })),
  );
  assert.deepEqual(violations, [], phase + ": accessible labels, statuses and contrast");
}
async function create(page, name, failure) {
  const creation = page.getByRole("region", { name: "Add a product", exact: true });
  await creation.waitFor();
  const show = creation.getByRole("button", { name: "Open", exact: true });
  if (await show.isVisible()) await show.click();
  await creation
    .getByRole("combobox", { name: "Brand and category", exact: true })
    .selectOption({ label: "Moktl · Mocktail Lounge" });
  await creation.getByRole("textbox", { name: "Product name", exact: true }).fill(name);
  await creation.getByRole("textbox", { name: "Base price (£)", exact: true }).fill("5.25");
  await creation
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("Synthetic citrus cooler for isolated browser checks");
  if (failure) await page.getByRole("button", { name: failure, exact: true }).click();
  await creation.getByRole("button", { name: "Save inactive draft", exact: true }).click();
  return creation;
}
async function reviewFood(page) {
  const open = page.getByRole("button", { name: "Open review", exact: true });
  if (await open.isVisible()) await open.click();
  await page
    .getByRole("textbox", { name: /^Serving or portion detail/ })
    .fill("One synthetic serving");
  await page
    .getByRole("textbox", { name: /^Ingredients/ })
    .fill("Synthetic citrus juice, water and sugar; disposable QA declaration.");
  await page
    .getByRole("textbox", { name: /^Cross-contact and preparation information/ })
    .fill("Synthetic shared-counter risk assessment for browser checks.");
  await page
    .getByRole("textbox", { name: /^Supplier \/ recipe evidence reference/ })
    .fill("PRIVATE-SYNTHETIC-PUBLICATION-REFERENCE");
  await page.getByRole("checkbox", { name: /^I have checked the current recipe/ }).check();
  await page
    .getByRole("button", { name: "Publish reviewed base-dish information", exact: true })
    .click();
  await waitFor(
    async () =>
      await page.getByRole("button", { name: "Preview publication", exact: true }).isEnabled(),
    "Current reviewed food and routing unlock the publication preview.",
  );
}
async function currentCounts(page) {
  return page.evaluate(() => window.__menuPublicationFixture.totals());
}
for (const [engineName, engine] of engines) {
  const browser = await engine.launch(
    engineName === "chromium" && process.env.MEALDECK_CHROMIUM_PATH
      ? { executablePath: process.env.MEALDECK_CHROMIUM_PATH, args: ["--no-sandbox"] }
      : {},
  );
  try {
    for (const profile of profiles) {
      const label = engineName + "-" + profile.name;
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      const errors = [],
        external = [],
        dialogs = [];
      let navigationProtected = false;
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("dialog", (dialog) => {
        dialogs.push(dialog.type());
        return dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss();
      });
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === "127.0.0.1" || url.protocol === "data:") return route.continue();
        external.push(url.origin);
        return route.abort();
      });
      try {
        await page.goto(fixtureUrl + "?stockOnly=1");
        const hide = page.getByRole("button", { name: "Mark out of stock: Existing catalogue fixture in this kitchen", exact: true });
        const restore = page.getByRole("button", { name: "Mark back in stock: Existing catalogue fixture in this kitchen", exact: true });
        await hide.click();
        await restore.waitFor();
        await page.reload();
        const stockFilters = page.getByRole("group", { name: "Filter by saved menu status" });
        await stockFilters.getByRole("button", { name: /^Out of stock/ }).click();
        await page.getByRole("checkbox", { name: "Select Existing catalogue fixture from Moktl" }).check();
        await stockFilters.getByRole("button", { name: /^Inactive/ }).click();
        await page.getByText("1 selected · 1 outside this view", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Mark back in stock", exact: true }).click();
        await page.getByRole("button", { name: "Confirm back in stock", exact: true }).click();
        await stockFilters.getByRole("button", { name: /^In stock/ }).click();
        await hide.waitFor();
        await page.goto(fixtureUrl);
        await page.getByRole("heading", { name: "Menu workspace", exact: true }).waitFor();
        await page
          .getByRole("button", { name: "Edit Existing catalogue fixture from Moktl", exact: true })
          .click();
        await page.getByText("Existing catalogue identity", { exact: true }).waitFor();
        assert.equal(
          await page
            .getByRole("button", { name: "Prepare standalone publication", exact: true })
            .count(),
          0,
          "Existing catalogue identities are not offered conversion.",
        );
        assert.equal(
          await page.getByRole("button", { name: "Preview publication", exact: true }).count(),
          0,
        );
        await page
          .getByRole("button", { name: "Edit Existing internal draft from Moktl", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Prepare standalone publication", exact: true })
          .click();
        await page.getByText(/internal product is prepared for standalone publication/).waitFor();
        assert.equal(
          (await currentCounts(page)).publicationWrites,
          0,
          "Preparing an old draft reserves identity without publication.",
        );
        const first = await create(
          page,
          "Confirmed detail recovery",
          "Simulate failed created detail",
        );
        await first.getByText(/was saved, but its current details could not be loaded/).waitFor();
        assert.equal((await currentCounts(page)).created, 1);
        const bookmark = await page.evaluate(() =>
          Object.entries(sessionStorage).filter(([key]) =>
            key.startsWith("mealdeck-product-created-v1:"),
          ),
        );
        assert.equal(
          bookmark.length,
          1,
          "Confirmed creation keeps a separate direct-reopen bookmark.",
        );
        assert.equal(JSON.parse(bookmark[0][1]).itemId.length, 36);
        assert.equal(bookmark[0][1].includes("Confirmed detail recovery"), false);
        await page.reload();
        await page
          .getByRole("heading", { name: "Confirmed detail recovery", level: 2, exact: true })
          .waitFor();
        assert.equal(
          (await currentCounts(page)).createCalls,
          1,
          "Confirmed bookmark reload only reads status/details.",
        );
        assert.equal(
          await page.getByRole("button", { name: "Open review", exact: true }).count(),
          1,
          "Product selection mounts exactly one food panel.",
        );

        const second = await create(page, "QA citrus cooler", "Simulate lost creation reply");
        await second
          .getByRole("heading", { name: "Product creation awaiting confirmation", exact: true })
          .waitFor();
        await second.getByText(/The product result is unconfirmed/).waitFor();
        const beforeRecovery = await currentCounts(page);
        assert.equal(beforeRecovery.created, 2);
        await inspect(page, "unknown-creation");
        await page.reload();
        await page
          .getByRole("heading", { name: "QA citrus cooler", level: 2, exact: true })
          .waitFor();
        assert.equal(
          (await currentCounts(page)).createCalls,
          beforeRecovery.createCalls,
          "Lost creation reload never submits a duplicate request.",
        );
        assert.equal((await currentCounts(page)).created, 2);
        const editor = page.getByRole("region", { name: "QA citrus cooler", exact: true });
        await editor
          .getByRole("combobox", { name: "Preparation station", exact: true })
          .selectOption({ label: "Drinks counter" });
        await page.getByRole("button", { name: "Simulate lost route reply", exact: true }).click();
        await editor.getByRole("button", { name: "Assign to kitchen", exact: true }).click();
        await editor.getByText(/The route result is unconfirmed/).waitFor();
        const routeWrites = (await currentCounts(page)).routeWrites;
        await editor.getByRole("button", { name: "Reload saved routes", exact: true }).click();
        await editor.getByText(/current saved route matches the requested change/).waitFor();
        assert.equal(
          (await currentCounts(page)).routeWrites,
          routeWrites,
          "Route readback does not repeat a write.",
        );
        await editor.getByRole("checkbox", { name: /^Active product/ }).check();
        await editor.getByRole("button", { name: "Save product", exact: true }).click();
        await waitFor(
          async () =>
            !(await editor.getByRole("button", { name: "Save product", exact: true }).isEnabled()),
          "Product activation is confirmed.",
        );
        await waitFor(
          async () =>
            await editor
              .getByRole("combobox", { name: "Preparation station", exact: true })
              .isEnabled(),
          "Active products retain repairable current routing.",
        );
        await editor
          .getByRole("combobox", { name: "Preparation station", exact: true })
          .selectOption({ label: "Second preparation counter" });
        const reviewedRouteWrites = (await currentCounts(page)).routeWrites;
        await editor.getByRole("button", { name: "Assign to kitchen", exact: true }).click();
        const currentRouteState = () => page.evaluate(() => {
          const product = window.__menuPublicationFixture.exportState().products.find(
            (row) => row.item.item_name === "QA citrus cooler",
          );
          return { active: product?.item.active === true, routes: product?.routes.length ?? 0 };
        });
        const removeFirst = editor.getByRole("button", { name: "Remove preparation route: Drinks counter", exact: true });
        const removeLast = editor.getByRole("button", { name: "Remove preparation route: Second preparation counter", exact: true });
        await waitFor(async () => {
          const state = await currentRouteState();
          return state.active && state.routes === 2 &&
            (await currentCounts(page)).routeWrites === reviewedRouteWrites + 1 &&
            await removeFirst.isEnabled() && await removeLast.isEnabled();
        }, "Second route must be durably saved and both route controls reconciled before removal.");
        await removeFirst.click();
        await waitFor(async () => {
          const state = await currentRouteState();
          return state.active && state.routes === 1 &&
            (await currentCounts(page)).routeWrites === reviewedRouteWrites + 2 &&
            (await removeFirst.count()) === 0 &&
            (await removeLast.count()) === 1 &&
            await removeLast.isDisabled() &&
            await editor.getByText(/An active product must keep an active route/).isVisible();
        }, "Last active route remains protected after the exact persisted removal is confirmed.");
        await page
          .getByRole("button", { name: "Simulate lost visibility reply", exact: true })
          .click();
        await page
          .getByRole("button", {
            name: "Mark back in stock: QA citrus cooler in this kitchen",
            exact: true,
          })
          .click();
        await page.getByText(/The kitchen availability result is unconfirmed/).waitFor();
        const visibilityGeneration = await page.evaluate(
          () => window.__menuPublicationFixture.exportState().generation,
        );
        await page.getByRole("button", { name: "Refresh menu", exact: true }).click();
        await page
          .getByRole("button", {
            name: "Mark out of stock: QA citrus cooler in this kitchen",
            exact: true,
          })
          .waitFor();
        assert.equal(
          await page.evaluate(() => window.__menuPublicationFixture.exportState().generation),
          visibilityGeneration,
          "Explicit availability refresh reads current state without replaying the toggle.",
        );
        await reviewFood(page);
        assert.equal(
          await page.getByRole("button", { name: "Open review", exact: true }).count(),
          0,
        );
        await editor.getByRole("button", { name: "Preview publication", exact: true }).click();
        await editor.getByRole("button", { name: "Publish this product", exact: true }).waitFor();
        const preview = editor.locator('[aria-label="Review publication action"]');
        assert.match(await preview.innerText(), /QA citrus cooler/);
        assert.match(await preview.innerText(), /£5\.25/);
        assert.equal((await preview.innerText()).includes("PRIVATE-SYNTHETIC"), false);
        await page.getByRole("button", { name: "Open customer menu", exact: true }).click();
        await page
          .getByText(
            "Finish or discard your menu, food-review, ingredient or recipe draft, and resolve any saved request, before changing workspace or kitchen.",
            { exact: true },
          )
          .waitFor();
        assert.equal(
          await editor.isVisible(),
          true,
          "A prepared publication blocks route navigation until checked/discarded.",
        );
        assert.equal(
          await preview.isVisible(),
          true,
          "The exact prepared preview remains open after blocked navigation.",
        );
        navigationProtected = true;
        await inspect(page, "publication-preview");
        await page.screenshot({ path: join(output, label + "-preview.png"), fullPage: true });
        await page
          .getByRole("button", { name: "Simulate missing publication commit", exact: true })
          .click();
        await editor.getByRole("button", { name: "Publish this product", exact: true }).click();
        await editor.getByText(/publication result is unconfirmed/i).waitFor();
        const originalAttempt = await page.evaluate(() =>
          JSON.parse(
            Object.entries(sessionStorage).find(([key]) =>
              key.startsWith("mealdeck-publication-v1:"),
            )[1],
          ),
        );
        assert.equal((await currentCounts(page)).publicationWrites, 0);
        await page
          .getByRole("button", { name: "Simulate changed kitchen price", exact: true })
          .click();
        await editor.getByRole("button", { name: "Check saved publication", exact: true }).click();
        await editor.getByText(/No matching saved publication action was found yet/).waitFor();
        await editor
          .getByRole("button", { name: "Retry same publication action", exact: true })
          .click();
        await editor.getByText(/Publication sources changed/).waitFor();
        await editor
          .getByRole("button", { name: "Close unused publication action", exact: true })
          .click();
        await editor.getByText(/The unused publication request is closed/).waitFor();
        assert.equal(
          (await currentCounts(page)).publicationWrites,
          0,
          "Closing an unused request does not publish or withdraw.",
        );
        assert.equal(
          await page.evaluate(
            (attempt) => window.__menuPublicationFixture.retryPublicationAttempt(attempt),
            originalAttempt,
          ),
          "conflict",
          "An original late retry stays permanently closed.",
        );
        await editor.getByRole("button", { name: "Preview publication", exact: true }).click();
        await editor.getByRole("button", { name: "Publish this product", exact: true }).waitFor();
        assert.match(
          await editor.locator('[aria-label="Review publication action"]').innerText(),
          /£5\.50/,
        );
        await page
          .getByRole("button", { name: "Simulate lost publication reply", exact: true })
          .click();
        await editor.getByRole("button", { name: "Publish this product", exact: true }).click();
        await editor
          .getByRole("heading", { name: "Publication action awaiting confirmation", exact: true })
          .waitFor();
        await editor.getByText(/publication result is unconfirmed/i).waitFor();
        const publicationCounts = await currentCounts(page);
        assert.equal(publicationCounts.publicationWrites, 1);
        await page.reload();
        await page
          .getByRole("heading", { name: "QA citrus cooler", level: 2, exact: true })
          .waitFor();
        await page.getByRole("button", { name: "Check saved publication", exact: true }).click();
        await page.getByText(/Publication confirmed at revision 1\./).waitFor();
        assert.equal(
          (await currentCounts(page)).publicationCalls,
          publicationCounts.publicationCalls,
          "History readback confirms first publication without a write or invented cursor.",
        );
        const publicItems = await page.evaluate(
          () => window.__menuPublicationFixture.publicSnapshot().items,
        );
        const simple = publicItems.find((item) => item.publication);
        assert.ok(simple);
        const privateItemId = await page.evaluate(
          () =>
            window.__menuPublicationFixture.exportState().products.find((item) => item.member).item
              .item_id,
        );
        assert.notEqual(
          simple.sku,
          "md-simple-" + privateItemId,
          "Public identity is independent of the private product UUID.",
        );
        assert.equal(
          JSON.stringify(publicItems).includes("PRIVATE-SYNTHETIC"),
          false,
          "Private evidence does not enter public projection.",
        );
        await page.getByRole("button", { name: "Load publication history", exact: true }).click();
        await page
          .getByText(/Published · revision 1/)
          .first()
          .waitFor();
        await inspect(page, "published-history");

        const customer = await exercisePublishedCustomer(page, { inspect, profile });
        await page
          .getByRole("heading", { name: "QA citrus cooler", level: 2, exact: true })
          .waitFor();
        await page.getByRole("button", { name: "Reload publication details", exact: true }).click();
        await page.getByRole("button", { name: "Review withdrawal", exact: true }).click();
        await page
          .getByRole("button", { name: "Simulate failed publication refresh", exact: true })
          .click();
        await page.getByRole("button", { name: "Confirm withdrawal", exact: true }).click();
        await page
          .getByText(
            /withdrawal is confirmed, but current product availability could not be loaded/,
          )
          .waitFor();
        assert.equal(
          (await page.evaluate(() => window.__menuPublicationFixture.publicSnapshot().items)).some(
            (item) => item.publication,
          ),
          false,
        );
        const withdrawnCount = (await currentCounts(page)).publicationWrites;
        await page.getByRole("button", { name: "Reload publication details", exact: true }).click();
        await page.getByText(/Withdrawn · revision/).waitFor();
        assert.equal((await currentCounts(page)).publicationWrites, withdrawnCount);
        await page.evaluate(() => window.__menuPublicationFixture.reopenProduct());
        await page.getByRole("button", { name: "Simulate stale food review", exact: true }).click();
        await page.getByRole("button", { name: "Reload publication details", exact: true }).click();
        await page
          .getByText("Publication retained; currently unavailable for new orders.", { exact: true })
          .waitFor();
        assert.equal(
          (await page.evaluate(() => window.__menuPublicationFixture.publicSnapshot().items)).some(
            (item) => item.publication,
          ),
          false,
          "Stale food blocks new discovery without withdrawing membership.",
        );
        await inspect(page, "stale-membership");
        await page.screenshot({ path: join(output, label + "-unavailable.png"), fullPage: true });
        const readOnlyPage = await context.newPage();
        readOnlyPage.on("pageerror", (error) => errors.push(error.message));
        const readonlyLedger = await page.evaluate(() =>
          window.__menuPublicationFixture.exportState(),
        );
        await readOnlyPage.addInitScript((state) => {
          sessionStorage.setItem(
            "mealdeck-synthetic-menu-publication-ledger-v1",
            JSON.stringify(state),
          );
          sessionStorage.setItem("mealdeck-synthetic-publication-route-v1", "/ops");
        }, readonlyLedger);
        await readOnlyPage.goto(fixtureUrl + "?readonly=1");
        await readOnlyPage.getByRole("heading", { name: "Menu workspace", exact: true }).waitFor();
        await readOnlyPage.getByText("Open a saved product reference", { exact: true }).click();
        await readOnlyPage
          .getByRole("textbox", { name: "Saved product reference", exact: true })
          .fill(privateItemId);
        await readOnlyPage
          .getByRole("button", { name: "Open product by reference", exact: true })
          .click();
        await readOnlyPage
          .getByRole("heading", { name: "QA citrus cooler", level: 2, exact: true })
          .waitFor();
        assert.equal(
          await readOnlyPage
            .getByRole("button", { name: "Save inactive draft", exact: true })
            .count(),
          0,
        );
        assert.equal(
          await readOnlyPage
            .getByRole("button", { name: "Assign to kitchen", exact: true })
            .count(),
          0,
        );
        assert.equal(
          await readOnlyPage
            .getByRole("button", { name: "Review withdrawal", exact: true })
            .count(),
          0,
        );
        await readOnlyPage
          .getByRole("button", { name: "Load publication history", exact: true })
          .click();
        await readOnlyPage.getByRole("button", { name: "Open review", exact: true }).click();
        await readOnlyPage.getByRole("textbox", { name: /^Ingredients/ }).waitFor();
        assert.equal(
          await readOnlyPage.getByRole("textbox", { name: /^Ingredients/ }).isDisabled(),
          true,
        );
        await inspect(readOnlyPage, "read-only-publication-history");
        await readOnlyPage.screenshot({
          path: join(output, label + "-read-only.png"),
          fullPage: true,
        });
        await readOnlyPage.close();
        const stored = await page.evaluate(() =>
          Object.entries(sessionStorage).filter(([key]) => !key.startsWith("mealdeck-synthetic-")),
        );
        assert.equal(
          JSON.stringify(stored).includes("PRIVATE-SYNTHETIC"),
          false,
          "Recovery storage excludes food evidence.",
        );
        assert.deepEqual(errors, [], "No browser runtime errors.");
        assert.deepEqual(external, [], "No external provider/network requests.");
        assert.ok(
          navigationProtected,
          "The real inline workspace guard must retain the prepared preview; confirmed closure later permits customer navigation.",
        );
        results.push({
          ...customer,
          profile: label,
          passed: true,
          navigationProtected,
          readOnly: true,
          browserDialogs: dialogs,
        });
        console.log(label + ": passed");
      } catch (error) {
        await page.screenshot({ path: join(output, label + "-failure.png"), fullPage: true });
        await writeFile(
          join(output, label + "-failure.txt"),
          String(error.stack ?? error) +
            "\n\n" +
            (await page.locator("body").innerText()) +
            "\n\nErrors: " +
            JSON.stringify(errors),
        );
        throw error;
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
assert.equal(
  results.length,
  engines.length * profiles.length,
  "Every selected browser and viewport must complete the full workflow.",
);
await writeFile(join(output, "results.json"), JSON.stringify(results, null, 2) + "\n");
await writeFile(
  join(output, "summary.md"),
  "## Standalone menu publication browser QA\n\n" +
    "Actual Operations, customer menu and group menu against the disposable local ledger.\n\n" +
    "| Profile | Result |\n| --- | --- |\n" +
    results.map((row) => `| ${row.profile} | Passed |`).join("\n") +
    `\n\n${results.length} of ${engines.length * profiles.length} selected profiles completed. Screenshots and machine-readable results are attached.\n`,
);
console.log(JSON.stringify({ passed: results.length, output }, null, 2));
