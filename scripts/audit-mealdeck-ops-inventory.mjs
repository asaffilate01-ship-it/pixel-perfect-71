/** Disposable browser fixture only. No customer, provider or production access. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const toolsDirectory = process.env.MEALDECK_BROWSER_QA_PACKAGES;
if (!toolsDirectory) throw new Error("Set MEALDECK_BROWSER_QA_PACKAGES to isolated browser tools.");
const require = createRequire(join(resolve(toolsDirectory), "package.json"));
const { chromium, webkit } = require("playwright");
const axePath = require.resolve("axe-core/axe.min.js");
const output = resolve("ops-inventory-qa-results");
await mkdir(output, { recursive: true });
const profiles = [
  { name: "small-mobile", width: 320, height: 568 },
  { name: "mobile", width: 390, height: 844 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];
const results = [];
async function waitFor(condition, message) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(message);
}
async function inspect(page, phase) {
  const overflow = await page.evaluate(() =>
    [...document.querySelectorAll("main, section, button, fieldset, input, textarea")]
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1);
      })
      .map((element) => ({
        tag: element.tagName,
        text: (element.textContent || element.getAttribute("aria-label") || "").slice(0, 100),
      })),
  );
  assert.deepEqual(overflow, [], phase + ": controls must remain within the viewport");
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    true,
    phase + ": no page-wide horizontal scroll",
  );
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async () =>
    (
      await window.axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
      })
    ).violations.map((item) => ({
      id: item.id,
      impact: item.impact,
      nodes: item.nodes.map((node) => node.target),
    })),
  );
  assert.deepEqual(violations, [], phase + ": accessible labels, statuses and contrast");
}

const engines = [
  ["chromium", chromium],
  ["webkit", webkit],
].filter(
  ([name]) =>
    !process.env.MEALDECK_BROWSER_QA_ENGINES ||
    process.env.MEALDECK_BROWSER_QA_ENGINES.split(",").includes(name),
);
assert.ok(engines.length > 0, "Select at least one supported browser engine.");
const selectedProfiles = profiles.filter(
  (value) =>
    !process.env.MEALDECK_BROWSER_QA_PROFILE ||
    value.name === process.env.MEALDECK_BROWSER_QA_PROFILE,
);
assert.ok(selectedProfiles.length > 0, "Select at least one supported viewport profile.");
const ingredientId = "24000000-0000-4000-8000-000000000005";
const itemId = "24000000-0000-4000-8000-000000000004";
async function goArea(page, name) {
  const button = page.getByRole("button", { name, exact: true });
  if (!(await button.isVisible()))
    await page.getByRole("button", { name: "More", exact: true }).click();
  await button.click();
}
async function refreshWorkspace(page) {
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  if (await refresh.isVisible()) {
    await refresh.click();
    return;
  }
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Refresh workspace", exact: true }).click();
  await page.keyboard.press("Escape");
}
async function count(page, name) {
  return Number(await page.getByLabel(name, { exact: true }).textContent());
}
for (const [engineName, engine] of engines) {
  const browser = await engine.launch(
    engineName === "chromium" && process.env.MEALDECK_CHROMIUM_PATH
      ? { executablePath: process.env.MEALDECK_CHROMIUM_PATH, args: ["--no-sandbox"] }
      : {},
  );
  try {
    for (const profile of selectedProfiles) {
      const label = engineName + "-" + profile.name;
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [],
        external = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("dialog", (dialog) =>
        dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss(),
      );
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === "127.0.0.1" || url.protocol === "data:") return route.continue();
        external.push(url.origin);
        return route.abort();
      });
      try {
        await page.goto(
          "http://127.0.0.1:4173/tests/fixtures/ops-inventory/__ops-inventory-qa.html",
        );
        await page.getByRole("heading", { name: "Recipe library", exact: true }).waitFor();
        await page.getByRole("combobox", { name: /^Dish/ }).selectOption(itemId);
        const method = page.getByRole("textbox", {
          name: "Method and kitchen instructions",
          exact: true,
        });
        await method.waitFor();
        await method.fill("Retained synthetic recipe method");
        await page.getByRole("textbox", { name: /^Quantity 1/ }).fill("25.125");
        await refreshWorkspace(page);
        await waitFor(
          async () => await method.isEnabled(),
          "recipe editor remains available after refresh",
        );
        assert.equal(
          await method.inputValue(),
          "Retained synthetic recipe method",
          "parent refresh must not discard recipe drafts",
        );
        await goArea(page, "Ingredients & stock");
        assert.equal(await method.isVisible(), true, "dirty recipe prevents section navigation");
        let kitchen = page.getByRole("combobox", { name: "Kitchen", exact: true });
        const mobileKitchen = !(await kitchen.isVisible());
        if (mobileKitchen) {
          await page.getByRole("button", { name: "More", exact: true }).click();
          kitchen = page.getByRole("combobox", { name: "Mobile kitchen", exact: true });
        }
        await kitchen.selectOption("24000000-0000-4000-8000-000000000008");
        if (mobileKitchen) await page.getByRole("button", { name: "More", exact: true }).click();
        assert.equal(
          await kitchen.inputValue(),
          "24000000-0000-4000-8000-000000000002",
          "dirty recipe prevents kitchen change",
        );
        if (mobileKitchen) await page.keyboard.press("Escape");
        await page.getByRole("link", { name: "MealDeck home", exact: true }).click();
        await waitFor(
          async () =>
            (await page.getByRole("alert").allTextContents()).some((text) =>
              text.includes("before changing workspace or kitchen"),
            ),
          "route exit reports retained draft",
        );
        assert.equal(
          await method.inputValue(),
          "Retained synthetic recipe method",
          "route exit cannot discard a recipe draft",
        );
        await page
          .getByRole("button", { name: "Simulate another recipe editor", exact: true })
          .click();
        await page.getByRole("button", { name: "Save recipe version", exact: true }).click();
        await waitFor(
          async () =>
            (await page.getByRole("alert").allTextContents()).some((text) =>
              text.includes("another screen"),
            ),
          "stale recipe save rejected",
        );
        assert.equal(await method.inputValue(), "Retained synthetic recipe method");
        await page.getByRole("button", { name: "Reload saved recipe", exact: true }).click();
        await waitFor(
          async () =>
            await page
              .getByRole("button", { name: "Save recipe version", exact: true })
              .isEnabled(),
          "recipe reload enables reviewed draft",
        );
        assert.equal(await method.inputValue(), "Retained synthetic recipe method");
        await page.getByRole("button", { name: "Save recipe version", exact: true }).click();
        await waitFor(
          async () =>
            (await page.getByRole("status").allTextContents()).some((text) =>
              text.includes("Recipe version 3 saved"),
            ),
          "checked recipe save confirmed",
        );
        await method.fill("Source reviewed synthetic recipe method");
        await page
          .getByRole("button", { name: "Simulate ingredient source change", exact: true })
          .click();
        await page.getByRole("button", { name: "Save recipe version", exact: true }).click();
        await waitFor(
          async () =>
            (await page.getByRole("alert").allTextContents()).some((text) =>
              text.includes("another screen"),
            ),
          "changed recipe source rejected",
        );
        await page.getByRole("button", { name: "Reload saved recipe", exact: true }).click();
        await page
          .getByRole("heading", { name: "Ingredient sources changed", exact: true })
          .waitFor();
        assert.equal(
          await page.getByRole("button", { name: "Save recipe version", exact: true }).isDisabled(),
          true,
          "reload cannot silently rebind source",
        );
        assert.equal(
          await page.getByRole("textbox", { name: /^Quantity 1/ }).inputValue(),
          "25.125",
        );
        await page
          .getByRole("button", { name: "Use current ingredient sources", exact: true })
          .click();
        assert.equal(await method.inputValue(), "Source reviewed synthetic recipe method");
        await page.getByRole("button", { name: "Save recipe version", exact: true }).click();
        await waitFor(
          async () =>
            (await page.getByRole("status").allTextContents()).some((text) =>
              text.includes("Recipe version 4 saved"),
            ),
          "source review permits checked save",
        );
        await method.fill("Confirmed after a synthetic lost recipe reply");
        await page.getByRole("button", { name: "Simulate lost recipe reply", exact: true }).click();
        await page.getByRole("button", { name: "Save recipe version", exact: true }).click();
        await waitFor(
          async () =>
            (await page.getByRole("alert").allTextContents()).some((text) =>
              text.includes("reply lost"),
            ),
          "lost recipe reply is explicit",
        );
        const recipeWrites = await count(page, "Synthetic recipe writes");
        await page.getByRole("button", { name: "Reload saved recipe", exact: true }).click();
        await waitFor(
          async () =>
            (await page.getByRole("status").allTextContents()).some((text) =>
              text.includes("Saved version 5"),
            ),
          "saved recipe recovered by read",
        );
        assert.equal(
          await page.getByRole("button", { name: "Save recipe version", exact: true }).isDisabled(),
          true,
          "equivalent recovered decimals do not create false draft",
        );
        assert.equal(
          await count(page, "Synthetic recipe writes"),
          recipeWrites,
          "recipe reload never resubmits a write",
        );
        await page.getByRole("button", { name: "Load saved recipe history", exact: true }).click();
        await page.getByText("Version 5 · Ingredient metadata captured", { exact: true }).click();
        await page
          .getByText("Version 1 · Legacy archive — metadata incomplete", { exact: true })
          .click();
        await inspect(page, "recipe-captured-and-legacy-history");
        await page.screenshot({ path: join(output, label + "-recipe.png"), fullPage: true });

        await goArea(page, "Ingredients & stock");
        await page.getByRole("heading", { name: "Stock movements", exact: true }).waitFor();
        const selection = page.getByRole("combobox", { name: /^Ingredient for movement history/ });
        await selection.selectOption(ingredientId);
        const quantity = page.getByRole("textbox", { name: /^Quantity change/ });
        const record = page.getByRole("button", { name: "Record stock movement", exact: true });
        await waitFor(async () => await quantity.isEnabled(), "stock source loaded");
        await quantity.fill("0.0001");
        await record.click();
        await waitFor(
          async () =>
            (await page.getByRole("alert").allTextContents()).some((text) =>
              text.includes("three decimal places"),
            ),
          "fourth decimal refused",
        );
        assert.equal(
          await count(page, "Synthetic stock writes"),
          0,
          "invalid quantity never dispatched",
        );
        await quantity.fill("0.125");
        await page
          .getByRole("textbox", { name: "Stock reason / reference", exact: true })
          .fill("Synthetic exact quantity");
        await refreshWorkspace(page);
        assert.equal(await quantity.inputValue(), "0.125", "workspace refresh retains quantity");
        await page.getByRole("button", { name: /^Ingredient records/ }).click();
        await page.getByRole("button", { name: /^Stock and movements/ }).click();
        assert.equal(await quantity.inputValue(), "0.125", "local view switch retains quantity");
        await page.getByRole("button", { name: "Simulate lost stock reply", exact: true }).click();
        await record.click();
        await page
          .getByRole("heading", { name: "Saved stock movement awaiting confirmation", exact: true })
          .waitFor();
        await waitFor(
          async () => (await count(page, "Synthetic stock records")) === 1,
          "saved stock survives lost reply",
        );
        await inspect(page, "stock-unknown-result");
        await page.screenshot({ path: join(output, label + "-stock-unknown.png"), fullPage: true });
        await page.reload();
        await page.getByRole("heading", { name: "Recipe library", exact: true }).waitFor();
        await goArea(page, "Ingredients & stock");
        await waitFor(
          async () => (await count(page, "Synthetic stock checks")) > 0,
          "stock remount checks status",
        );
        await waitFor(async () => await record.isVisible(), "recorded request resolves on remount");
        assert.equal(await count(page, "Synthetic stock records"), 1);
        assert.equal(
          await count(page, "Synthetic stock writes"),
          1,
          "remount does not resend stock",
        );
        await waitFor(async () => await quantity.isEnabled(), "recovered ingredient source loaded");
        await quantity.fill("1.5");
        await page
          .getByRole("button", { name: "Simulate unavailable stock save", exact: true })
          .click();
        await record.click();
        await waitFor(
          async () =>
            await page
              .getByRole("button", { name: "Close unused stock request", exact: true })
              .isEnabled(),
          "unavailable request retained",
        );
        await page.getByRole("button", { name: "Close unused stock request", exact: true }).click();
        await waitFor(async () => await record.isVisible(), "unused stock request closed");
        assert.equal(await count(page, "Synthetic stock records"), 1);
        await quantity.fill("2");
        await page
          .getByRole("button", { name: "Simulate ingredient source change", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Reload ingredient and history", exact: true })
          .click();
        await waitFor(
          async () =>
            await page
              .getByRole("button", { name: "Use current ingredient details", exact: true })
              .isVisible(),
          "source change requires explicit reset",
        );
        assert.equal(await quantity.inputValue(), "2", "source change retains draft quantity");
        assert.equal(await record.isDisabled(), true);
        await refreshWorkspace(page);
        await page
          .getByRole("button", { name: "Use current ingredient details", exact: true })
          .click();
        assert.equal(await quantity.inputValue(), "");
        await inspect(page, "stock-source-review-and-history");
        const scroll = page.getByRole("region", {
          name: "Recent stock movement records",
          exact: true,
        });
        await scroll.focus();
        assert.equal(await scroll.evaluate((element) => document.activeElement === element), true);
        if (await scroll.evaluate((element) => element.scrollWidth > element.clientWidth + 1)) {
          await page.keyboard.press("ArrowRight");
          await waitFor(
            async () => await scroll.evaluate((element) => element.scrollLeft > 0),
            "keyboard scrolls stock history horizontally",
          );
        }

        await page.getByRole("button", { name: /^Ingredient records/ }).click();
        await page
          .getByRole("combobox", { name: /^Ingredient(?:\s|$)/ })
          .selectOption(ingredientId);
        const supplier = page.getByRole("textbox", { name: "Supplier", exact: true });
        await supplier.waitFor();
        assert.equal(
          await page.getByLabel(/^Base unit/).isDisabled(),
          true,
          "used unit cannot change",
        );
        await supplier.fill("Synthetic updated supplier");
        await page
          .getByRole("textbox", { name: "Reason for this change", exact: true })
          .fill("Reviewed synthetic label revision");
        await refreshWorkspace(page);
        assert.equal(
          await supplier.inputValue(),
          "Synthetic updated supplier",
          "ingredient draft survives parent refresh",
        );
        await goArea(page, "Recipes");
        assert.equal(await supplier.isVisible(), true, "dirty ingredient prevents section switch");
        await page
          .getByRole("button", { name: "Simulate lost ingredient reply", exact: true })
          .click();
        await page.getByRole("button", { name: "Save ingredient changes", exact: true }).click();
        await page
          .getByRole("heading", { name: "Ingredient save needs checking", exact: true })
          .waitFor();
        await waitFor(
          async () => (await count(page, "Synthetic ingredient writes")) === 1,
          "ingredient request dispatched",
        );
        const markers = await page.evaluate(() =>
          Object.entries(sessionStorage).filter(([key]) =>
            key.startsWith("mealdeck:ingredient-request:"),
          ),
        );
        assert.equal(markers.length, 1);
        assert.equal(
          markers[0][1].includes("supplier"),
          false,
          "private supplier evidence stays out of recovery marker",
        );
        await inspect(page, "ingredient-unknown-result");
        await page.reload();
        await page.getByRole("heading", { name: "Recipe library", exact: true }).waitFor();
        await goArea(page, "Ingredients & stock");
        await waitFor(
          async () => (await count(page, "Synthetic ingredient checks")) > 0,
          "ingredient remount checks saved request",
        );
        await page.getByRole("button", { name: /^Ingredient records/ }).click();
        await supplier.waitFor();
        await waitFor(async () => await supplier.isEnabled(), "ingredient recovery completes");
        assert.equal(await supplier.inputValue(), "Synthetic updated supplier");
        assert.equal(
          await count(page, "Synthetic ingredient writes"),
          1,
          "ingredient remount never repeats save",
        );
        await page.getByText(/^Source history ·/).click();
        assert.match(await page.locator("main").innerText(), /Synthetic updated supplier/);
        await page.getByRole("button", { name: "Archive ingredient", exact: true }).click();
        await page
          .getByRole("textbox", { name: "Reason for this change", exact: true })
          .fill("Synthetic archived specification");
        await page
          .getByRole("button", { name: "Save and archive ingredient", exact: true })
          .click();
        await waitFor(
          async () =>
            (await page.getByRole("alert").allTextContents()).some((text) =>
              text.includes("acknowledge"),
            ),
          "archiving linked ingredient needs acknowledgement",
        );
        assert.equal(await count(page, "Synthetic ingredient writes"), 1);
        await page.getByRole("checkbox", { name: /^I have reviewed the linked recipes/ }).check();
        await page
          .getByRole("button", { name: "Save and archive ingredient", exact: true })
          .click();
        await waitFor(
          async () => (await count(page, "Synthetic ingredient writes")) === 2,
          "archive sent after acknowledgement",
        );
        await waitFor(
          async () =>
            await page
              .getByRole("button", { name: "Reactivate ingredient", exact: true })
              .isEnabled(),
          "archive confirmed",
        );
        await inspect(page, "ingredient-history-and-archive");
        await page.screenshot({
          path: join(output, label + "-ingredient-history.png"),
          fullPage: true,
        });
        assert.deepEqual(errors, [], "no runtime errors");
        assert.deepEqual(external, [], "no external requests");
        results.push({ profile: label, pass: true });
        console.log("PASS", label);
      } catch (error) {
        console.error("FAIL", label, error);
        await page
          .screenshot({ path: join(output, label + "-failure.png"), fullPage: true })
          .catch(() => {});
        await writeFile(
          join(output, label + "-failure.txt"),
          await page
            .locator("body")
            .innerText()
            .catch(() => "Page unavailable after browser failure."),
        );
        results.push({ profile: label, pass: false, error: String(error), errors, external });
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
await writeFile(join(output, "report.json"), JSON.stringify(results, null, 2));
await writeFile(
  join(output, "summary.md"),
  "# Ingredient, stock and recipe browser QA\n\n" +
    results
      .map(
        (result) =>
          `- ${result.pass ? "PASS" : "FAIL"} ${result.profile}${result.error ? ": " + result.error : ""}`,
      )
      .join("\n") +
    "\n",
);
if (results.some((result) => !result.pass)) process.exitCode = 1;
