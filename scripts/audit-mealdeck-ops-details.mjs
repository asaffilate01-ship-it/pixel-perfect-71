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
const output = resolve("ops-details-qa-results");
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
  (profile) =>
    !process.env.MEALDECK_BROWSER_QA_PROFILE ||
    profile.name === process.env.MEALDECK_BROWSER_QA_PROFILE,
);
assert.ok(selectedProfiles.length > 0, "Select at least one supported viewport profile.");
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
      const errors = [],
        external = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === "127.0.0.1" || url.protocol === "data:") return route.continue();
        external.push(url.origin);
        return route.abort();
      });
      try {
        await page.goto("http://127.0.0.1:4173/tests/fixtures/ops-details/__ops-details-qa.html");
        await page.getByRole("heading", { name: "Operations and menu detail checks" }).waitFor();
        const editor = page.getByRole("region", { name: "Synthetic product editor", exact: true });
        const customer = page.getByRole("region", {
          name: "Synthetic customer information",
          exact: true,
        });
        const finance = page.getByRole("region", {
          name: "Synthetic finance dashboard",
          exact: true,
        });
        assert.match(await customer.innerText(), /have not been confirmed/);
        await inspect(page, "initial-unknown-information");
        await editor.getByRole("button", { name: "Open review", exact: true }).click();
        const ingredients = editor.getByRole("textbox", { name: /^Ingredients/ });
        await ingredients.waitFor();
        const publish = editor.getByRole("button", {
          name: "Publish reviewed base-dish information",
          exact: true,
        });
        assert.equal(
          await publish.isDisabled(),
          true,
          "Publication requires an explicit human review",
        );
        await editor
          .getByRole("textbox", { name: /^Serving or portion/ })
          .fill("One synthetic test portion");
        await ingredients.fill(
          "Synthetic QA ingredients: rice, milk and seasoning. This fixture describes no real product.",
        );
        await editor
          .getByRole("group", { name: "Contains", exact: true })
          .getByRole("checkbox", { name: "Milk", exact: true })
          .check();
        await editor
          .getByRole("group", { name: "May contain", exact: true })
          .getByRole("checkbox", { name: "Sesame", exact: true })
          .check();
        await editor
          .getByRole("textbox", { name: /^Cross-contact/ })
          .fill("Synthetic shared preparation assessment; no real suitability claim.");
        await editor
          .getByRole("textbox", { name: /^Supplier \/ recipe/ })
          .fill("PRIVATE-SYNTHETIC-SUPPLIER-REFERENCE");
        const attestation = editor.getByRole("checkbox", { name: /^I have checked/ });
        await attestation.focus();
        await page.keyboard.press("Space");
        assert.equal(await publish.isEnabled(), true);
        await publish.click();
        await waitFor(
          async () =>
            (await customer.innerText()).includes(
              "Reviewed information for the standard base dish",
            ),
          "Reviewed information appears in the public component",
        );
        assert.match(await customer.innerText(), /Contains: Milk/);
        assert.match(await customer.innerText(), /May contain: Sesame/);
        assert.match(await customer.innerText(), /selected options, extras and substitutions/);
        assert.ok(
          !(await customer.innerText()).includes("PRIVATE-SYNTHETIC"),
          "Private evidence stays out of customer information",
        );
        await inspect(page, "reviewed-information");
        await page.screenshot({
          path: join(output, label + "-reviewed-information.png"),
          fullPage: true,
        });

        const revised = "Revised synthetic rice and milk details that must survive a conflict.";
        await ingredients.fill(revised);
        assert.equal(
          await attestation.isChecked(),
          false,
          "Editing food information clears the prior attestation",
        );
        assert.equal(await publish.isDisabled(), true);
        await attestation.check();
        await page
          .getByRole("button", { name: "Simulate master product edit", exact: true })
          .click();
        await waitFor(
          async () => (await editor.innerText()).includes("Review required again"),
          "Master product changes refresh the saved food-review status",
        );
        assert.equal(
          await ingredients.inputValue(),
          revised,
          "Refreshing the product source retains the local food draft",
        );
        assert.equal(
          await attestation.isChecked(),
          false,
          "Master product changes require a fresh attestation",
        );
        assert.equal(await publish.isDisabled(), true);
        assert.match(await customer.innerText(), /have not been confirmed/);
        await page
          .getByRole("button", { name: "Simulate another food editor", exact: true })
          .click();
        await attestation.check();
        await publish.click();
        await editor.getByRole("alert").waitFor();
        assert.equal(
          await ingredients.inputValue(),
          revised,
          "A conflict preserves the local draft",
        );
        assert.equal(
          await publish.isDisabled(),
          true,
          "A conflict requires reloading the saved record",
        );
        await editor.getByRole("button", { name: "Reload saved record", exact: true }).click();
        await waitFor(
          async () => (await editor.innerText()).includes("Your draft is retained"),
          "The latest saved revision is loaded for review",
        );
        assert.equal(await ingredients.inputValue(), revised);
        assert.equal(
          await attestation.isChecked(),
          false,
          "Reloading the current revision clears attestation",
        );
        await attestation.check();
        await publish.click();
        await waitFor(
          async () =>
            (await customer.innerText()).includes(
              "Reviewed information for the standard base dish",
            ),
          "A fresh review publishes the retained draft against the current source and revision",
        );
        assert.ok(
          (await customer.innerText()).includes(revised),
          "The reviewed customer information includes the retained ingredient draft",
        );
        await editor
          .getByRole("button", { name: "Save as draft / withdraw review", exact: true })
          .click();
        await waitFor(
          async () => (await customer.innerText()).includes("have not been confirmed"),
          "Withdrawing approval removes the public declaration",
        );

        await page
          .getByRole("button", { name: "Simulate lost expense reply", exact: true })
          .click();
        await finance.getByRole("textbox", { name: "Amount (£)", exact: true }).fill("12.34");
        await finance
          .getByRole("textbox", { name: "Reference / note", exact: true })
          .fill("Synthetic receipt 001");
        await finance.getByRole("button", { name: "Save expense", exact: true }).click();
        await finance
          .getByRole("heading", { name: "Saved expense awaiting confirmation" })
          .waitFor();
        assert.equal(
          await page.getByLabel("Synthetic recorded expenses", { exact: true }).innerText(),
          "1",
        );
        assert.equal(
          await page.getByLabel("Synthetic expense save calls", { exact: true }).innerText(),
          "1",
        );
        await inspect(page, "expense-uncertain-response");
        await page.screenshot({
          path: join(output, label + "-expense-recovery.png"),
          fullPage: true,
        });
        await finance.getByRole("button", { name: "Check saved request", exact: true }).click();
        await waitFor(
          async () =>
            (await finance.getByRole("button", { name: "Save expense", exact: true }).count()) ===
            1,
          "Status lookup recovers the committed expense",
        );
        assert.equal(
          await page.getByLabel("Synthetic expense save calls", { exact: true }).innerText(),
          "1",
          "Status recovery does not send another expense",
        );

        await page
          .getByRole("button", { name: "Simulate lost expense reply", exact: true })
          .click();
        await finance.getByRole("textbox", { name: "Amount (£)", exact: true }).fill("6.75");
        await finance
          .getByRole("textbox", { name: "Reference / note", exact: true })
          .fill("Synthetic receipt 002");
        await finance.getByRole("button", { name: "Save expense", exact: true }).click();
        await finance
          .getByRole("heading", { name: "Saved expense awaiting confirmation" })
          .waitFor();
        await page.reload();
        await waitFor(
          async () =>
            (await finance.innerText()).includes(
              "Expense recorded once. It remains an unreconciled operating record.",
            ) &&
            (await finance.getByRole("button", { name: "Save expense", exact: true }).isEnabled()),
          "Page refresh restores and verifies the saved expense before enabling a new entry",
        );
        assert.equal(
          await page.getByLabel("Synthetic recorded expenses", { exact: true }).innerText(),
          "2",
        );
        assert.equal(
          await page.getByLabel("Synthetic expense save calls", { exact: true }).innerText(),
          "2",
          "Mount recovery never automatically resubmits",
        );
        assert.equal(
          await page.getByLabel("Synthetic expense status calls", { exact: true }).innerText(),
          "2",
          "The refreshed tab checks the original saved request",
        );
        assert.equal(
          await page.evaluate(
            () =>
              Object.keys(sessionStorage).filter((key) => key.startsWith("mealdeck-expense-v1:"))
                .length,
          ),
          0,
          "Only a verified result clears the pending recovery request",
        );

        await page
          .getByRole("button", { name: "Simulate unavailable expense save", exact: true })
          .click();
        await finance.getByRole("textbox", { name: "Amount (£)", exact: true }).fill("3.50");
        await finance.getByRole("button", { name: "Save expense", exact: true }).click();
        await finance
          .getByRole("heading", { name: "Saved expense awaiting confirmation" })
          .waitFor();
        await finance.getByRole("button", { name: "Close unused request", exact: true }).click();
        await waitFor(
          async () =>
            (await finance.getByRole("button", { name: "Save expense", exact: true }).count()) ===
            1,
          "Closing an unused request restores the editable form",
        );
        assert.equal(
          await page.getByLabel("Synthetic recorded expenses", { exact: true }).innerText(),
          "2",
          "An unused request creates no expense",
        );
        assert.match(await finance.innerText(), /Europe\/London/);
        assert.match(await finance.innerText(), /Checkout deadline passed/);
        assert.match(await finance.innerText(), /awaiting reconciliation/);
        await inspect(page, "recovered-financials");
        const expenseRows = finance.getByRole("region", {
          name: "Recorded expense rows",
          exact: true,
        });
        if (await expenseRows.evaluate((element) => element.scrollWidth > element.clientWidth)) {
          await expenseRows.focus();
          await page.keyboard.press("ArrowRight");
          await waitFor(
            async () => await expenseRows.evaluate((element) => element.scrollLeft > 0),
            "Overflowing expense rows can be scrolled with the keyboard",
          );
        }
        assert.deepEqual(errors, [], "No browser runtime errors");
        assert.deepEqual(
          external,
          [],
          "The fixture never contacts a live backend or external site",
        );
        results.push({ profile: label, passed: true });
        console.log("PASS operations details " + label);
      } catch (error) {
        results.push({ profile: label, passed: false, error: String(error), errors, external });
        await page
          .screenshot({ path: join(output, label + "-failure.png"), fullPage: true })
          .catch(() => {});
        console.error("FAIL operations details " + label + ": " + String(error));
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
await writeFile(join(output, "results.json"), JSON.stringify(results, null, 2));
await writeFile(
  join(output, "summary.md"),
  "# Operations and food information browser QA\n\n" +
    results.map((result) => `- ${result.passed ? "PASS" : "FAIL"}: ${result.profile}`).join("\n") +
    "\n\nSynthetic fixtures only; no live customer, payment, product declaration or provider action.\n",
);
assert.equal(
  results.filter((result) => result.passed).length,
  engines.length * selectedProfiles.length,
  "Every selected operations detail profile must pass",
);
