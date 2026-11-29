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
const output = resolve("food-review-qa-results");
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
        external = [],
        dialogs = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("dialog", (dialog) => {
        dialogs.push({ type: dialog.type(), message: dialog.message() });
        return dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss();
      });
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === "127.0.0.1" || url.protocol === "data:") return route.continue();
        external.push(url.origin);
        return route.abort();
      });
      try {
        const fixtureUrl = "http://127.0.0.1:4173/tests/fixtures/food-review/__food-review-qa.html";
        await page.goto(fixtureUrl);
        await page.getByRole("heading", { name: "Menu workspace", exact: true }).waitFor();
        await page
          .getByRole("button", {
            name: "Edit Synthetic review bowl from Synthetic brand",
            exact: true,
          })
          .click();
        const productName = page.getByRole("textbox", { name: "Product name", exact: true });
        await productName.fill("Retained synthetic product draft");
        await refreshWorkspace(page);
        await waitFor(
          async () => await productName.isEnabled(),
          "menu refresh finishes without unmounting the draft",
        );
        assert.equal(await productName.inputValue(), "Retained synthetic product draft");
        await page.getByRole("button", { name: "Food reviews", exact: true }).click();
        assert.equal(await productName.isVisible(), true, "menu subviews protect product drafts");
        await goArea(page, "Recipes");
        assert.equal(
          await productName.isVisible(),
          true,
          "workspace section guards include menu drafts",
        );
        await page.getByRole("link", { name: "MealDeck home", exact: true }).click();
        assert.equal(await productName.isVisible(), true, "router navigation retains menu drafts");
        await page
          .getByRole("button", { name: "Simulate failed workspace refresh", exact: true })
          .click();
        await refreshWorkspace(page);
        await page.getByRole("button", { name: "Recheck workspace", exact: true }).waitFor();
        assert.equal(
          await productName.inputValue(),
          "Retained synthetic product draft",
          "a failed parent read keeps the same draft",
        );
        assert.equal(
          await page.getByRole("button", { name: "Save product", exact: true }).isDisabled(),
          true,
        );
        await page.getByRole("button", { name: "Recheck workspace", exact: true }).click();
        await waitFor(
          async () =>
            await page.getByRole("button", { name: "Save product", exact: true }).isEnabled(),
          "verified workspace reload restores checked editing",
        );
        await page.getByRole("button", { name: "Discard changes", exact: true }).click();

        await page
          .getByRole("button", { name: "Edit Synthetic dish 03 from Synthetic brand", exact: true })
          .click();
        await page.getByRole("button", { name: "Open review", exact: true }).click();
        const productFood = page.getByRole("textbox", { name: /^Ingredients/ });
        await productFood.fill("Synthetic product reviewer pending-write draft");
        await page
          .getByRole("button", {
            name: "Edit Synthetic review bowl from Synthetic brand",
            exact: true,
          })
          .click();
        const discardProduct = page.getByRole("button", {
          name: "Discard and open product",
          exact: true,
        });
        await discardProduct.waitFor();
        await page.getByRole("button", { name: "Hold next food save", exact: true }).click();
        await page
          .getByRole("button", { name: "Save food-information draft", exact: true })
          .click();
        await waitFor(
          async () => (await page.getByLabel("Synthetic save held").textContent()) === "yes",
          "product food writer is held with an existing selection prompt",
        );
        assert.equal(
          await discardProduct.isDisabled(),
          true,
          "an existing discard prompt cannot unmount a pending product food write",
        );
        assert.equal(
          await productFood.inputValue(),
          "Synthetic product reviewer pending-write draft",
        );
        await page.getByRole("button", { name: "Release held food save", exact: true }).click();
        await waitFor(
          async () => await discardProduct.isEnabled(),
          "confirmed food save releases navigation lock",
        );
        await discardProduct.click();
        assert.equal(await productName.inputValue(), "Synthetic review bowl");

        const categories = page.getByRole("region", { name: "Categories", exact: true });
        await categories
          .getByRole("button", {
            name: "Edit Synthetic dishes category for Synthetic brand",
            exact: true,
          })
          .click();
        const categoryName = categories.getByRole("textbox", {
          name: "Category name",
          exact: true,
        });
        await categoryName.fill("Retained synthetic category draft");
        await page
          .getByRole("button", { name: "Simulate failed category read", exact: true })
          .click();
        await categories.getByRole("button", { name: "Reload categories", exact: true }).click();
        await waitFor(
          async () => (await categories.innerText()).includes("Synthetic category read failed"),
          "failed category read is explicit",
        );
        assert.equal(await categoryName.inputValue(), "Retained synthetic category draft");
        assert.equal(
          await categories.getByRole("button", { name: "Save category", exact: true }).isDisabled(),
          true,
        );
        await page.getByRole("button", { name: "Food reviews", exact: true }).click();
        assert.equal(await categoryName.isVisible(), true, "category drafts protect menu subviews");
        await page
          .getByRole("button", { name: "Simulate missing menu details", exact: true })
          .click();
        await categories.getByRole("button", { name: "Reload categories", exact: true }).click();
        await categories
          .getByRole("button", { name: "Review latest category", exact: true })
          .click();
        await waitFor(
          async () => (await categories.innerText()).includes("not returned in the latest list"),
          "missing category retains a visible local draft",
        );
        assert.equal(await categoryName.inputValue(), "Retained synthetic category draft");
        assert.equal(
          await categories.getByRole("button", { name: "Save category", exact: true }).isDisabled(),
          true,
        );
        await categories.getByRole("button", { name: "Reset edits", exact: true }).click();

        const addOns = page.getByRole("region", { name: "Add-ons & upgrades", exact: true });
        await addOns
          .getByRole("button", {
            name: "Edit Synthetic seasoning in Synthetic extras",
            exact: true,
          })
          .click();
        const addOnName = addOns.getByRole("textbox", { name: "Add-on name", exact: true });
        await addOnName.fill("Retained synthetic add-on draft");
        await page
          .getByRole("button", { name: "Simulate failed add-on read", exact: true })
          .click();
        await addOns.getByRole("button", { name: "Reload add-ons", exact: true }).click();
        await waitFor(
          async () => (await addOns.innerText()).includes("Synthetic add-on read failed"),
          "failed add-on read is explicit",
        );
        assert.equal(await addOnName.inputValue(), "Retained synthetic add-on draft");
        assert.equal(
          await addOns.getByRole("button", { name: "Save add-on", exact: true }).isDisabled(),
          true,
        );
        await page.getByRole("button", { name: "Food reviews", exact: true }).click();
        assert.equal(await addOnName.isVisible(), true, "add-on drafts protect menu subviews");
        await addOns.getByRole("button", { name: "Reload add-ons", exact: true }).click();
        await addOns.getByRole("button", { name: "Review latest add-on", exact: true }).click();
        await waitFor(
          async () => (await addOns.innerText()).includes("not returned in the latest list"),
          "missing add-on retains a visible local draft",
        );
        assert.equal(await addOnName.inputValue(), "Retained synthetic add-on draft");
        assert.equal(
          await addOns.getByRole("button", { name: "Save add-on", exact: true }).isDisabled(),
          true,
        );
        await addOns.getByRole("button", { name: "Reset add-on edits", exact: true }).click();
        await page.getByRole("button", { name: "Restore menu details", exact: true }).click();
        await page.getByRole("button", { name: "Food reviews", exact: true }).click();
        const queue = page.getByRole("region", { name: "Food review queue", exact: true });
        const editor = page.getByRole("region", { name: "Selected food review", exact: true });
        await waitFor(
          async () => (await queue.innerText()).includes("30 matching products · 25 loaded"),
          "queue counts come from full server scope, not the three menu props",
        );
        await page.getByRole("button", { name: "Load more food reviews", exact: true }).click();
        await waitFor(
          async () => (await queue.innerText()).includes("30 matching products · 30 loaded"),
          "queue pages retain distinct product identities",
        );
        await page.getByRole("button", { name: "Review Synthetic dish 27", exact: true }).click();
        const ingredients = editor.getByRole("textbox", { name: /^Ingredients/ });
        await ingredients.fill("Retained draft outside the capped product list");
        await page.getByRole("button", { name: "Review Synthetic dish 28", exact: true }).click();
        await page
          .getByRole("heading", { name: "Keep the current food review?", exact: true })
          .waitFor();
        await page.getByRole("button", { name: "Keep editing food review", exact: true }).click();
        assert.equal(
          await ingredients.inputValue(),
          "Retained draft outside the capped product list",
          "explicit keep retains the selected review and draft",
        );
        let signOut = page
          .getByRole("button", { name: "Sign out", exact: true })
          .filter({ visible: true });
        if (!(await signOut.count())) {
          await page.getByRole("button", { name: "More", exact: true }).click();
          signOut = page
            .getByRole("button", { name: "Sign out", exact: true })
            .filter({ visible: true });
        }
        const dialogsBeforeSignOut = dialogs.length;
        await signOut.click();
        assert.equal(
          dialogs.length,
          dialogsBeforeSignOut + 1,
          "dirty sign-out requires an explicit choice",
        );
        assert.match(dialogs.at(-1).message, /discard unsaved form changes/);
        await page.keyboard.press("Escape");
        assert.equal(
          await ingredients.inputValue(),
          "Retained draft outside the capped product list",
          "cancelled sign-out retains the review",
        );
        const search = queue.getByRole("textbox", { name: "Search food reviews", exact: true });
        await search.fill("no such synthetic product");
        await queue.getByRole("button", { name: "Search", exact: true }).click();
        await waitFor(
          async () => (await queue.innerText()).includes("No products match"),
          "empty search has a truthful state",
        );
        assert.equal(
          await ingredients.inputValue(),
          "Retained draft outside the capped product list",
          "queue filter does not unmount selected reviewer",
        );
        await refreshWorkspace(page);
        await waitFor(
          async () => await ingredients.isEnabled(),
          "reviewer remains mounted through workspace refresh",
        );
        assert.equal(
          await ingredients.inputValue(),
          "Retained draft outside the capped product list",
        );
        await editor
          .getByRole("button", { name: "Discard food-information draft", exact: true })
          .click();
        await waitFor(
          async () => (await ingredients.inputValue()) === "",
          "explicit discard restores the last loaded document",
        );
        await search.fill("review bowl");
        await queue.getByRole("button", { name: "Search", exact: true }).click();
        await page
          .getByRole("button", { name: "Review Synthetic review bowl", exact: true })
          .click();
        await waitFor(
          async () => (await editor.innerText()).includes("An ingredient source record changed."),
          "captured source comparison identifies supplier/source revision change",
        );
        assert.ok(
          !(await queue.innerText()).includes("PRIVATE-SYNTHETIC"),
          "queue omits private declaration evidence",
        );
        await editor.getByRole("button", { name: "Load food review history", exact: true }).click();
        await editor
          .getByRole("heading", { name: "Revision 1 · Published review", exact: true })
          .waitFor();
        assert.match(
          await editor.innerText(),
          /Historical recipe and ingredient source details were not captured/,
        );
        assert.match(await editor.innerText(), /Source snapshot captured with this saved revision/);
        const historyDisclosure = editor
          .locator("summary")
          .filter({ hasText: "Saved declaration and private evidence" })
          .first();
        await historyDisclosure.focus();
        await page.keyboard.press("Enter");
        assert.equal(
          await historyDisclosure.evaluate((element) => element.parentElement.open),
          true,
          "history disclosure works from the keyboard",
        );
        await inspect(page, "queue-and-source-history");
        await page.screenshot({
          path: join(output, label + "-review-history.png"),
          fullPage: true,
        });

        const draft = "Retained synthetic rice and milk details after external changes";
        await ingredients.fill(draft);
        const attestation = editor.getByRole("checkbox", { name: /^I have checked/ });
        const publish = editor.getByRole("button", {
          name: "Publish reviewed base-dish information",
          exact: true,
        });
        await attestation.focus();
        await page.keyboard.press("Space");
        assert.equal(await publish.isEnabled(), true);
        await page
          .getByRole("button", { name: "Simulate ingredient source change", exact: true })
          .click();
        await page.getByRole("button", { name: "Refresh review queue", exact: true }).click();
        await waitFor(
          async () =>
            (await editor.innerText()).includes(
              "Your retained draft began with different source records",
            ),
          "draft origin is retained independently from refreshed sources",
        );
        assert.equal(await ingredients.inputValue(), draft);
        assert.equal(await attestation.isChecked(), false, "new source requires a new attestation");
        assert.equal(await publish.isDisabled(), true);
        await page.getByRole("button", { name: "Products & choices", exact: true }).click();
        assert.equal(await ingredients.isVisible(), true, "food draft guards menu subviews");
        let kitchen = page.getByRole("combobox", { name: "Kitchen", exact: true });
        const mobileKitchen = !(await kitchen.isVisible());
        if (mobileKitchen) {
          await page.getByRole("button", { name: "More", exact: true }).click();
          kitchen = page.getByRole("combobox", { name: "Mobile kitchen", exact: true });
        }
        await kitchen.selectOption("25000000-0000-4000-8000-000000000009");
        if (mobileKitchen) await page.getByRole("button", { name: "More", exact: true }).click();
        assert.equal(
          await kitchen.inputValue(),
          "25000000-0000-4000-8000-000000000002",
          "food draft guards kitchen scope",
        );
        if (mobileKitchen) await page.keyboard.press("Escape");
        await page
          .getByRole("button", { name: "Simulate another food editor", exact: true })
          .click();
        await attestation.check();
        await publish.click();
        await waitFor(
          async () =>
            (await editor.innerText()).includes("Reload the saved record before retrying"),
          "concurrent save is rejected without replacing the local draft",
        );
        assert.equal(await ingredients.inputValue(), draft);
        await editor.getByRole("button", { name: "Reload saved record", exact: true }).click();
        await waitFor(
          async () => (await editor.innerText()).includes("Your draft is retained"),
          "explicit conflict read preserves the draft",
        );
        await attestation.check();
        await page
          .getByRole("button", { name: "Simulate failed source read", exact: true })
          .click();
        const beforeConfirmedSave = await count(page, "Synthetic food save calls");
        await publish.click();
        await waitFor(
          async () =>
            (await editor.innerText()).includes(
              "was saved, but current sources could not be refreshed",
            ),
          "confirmed save is retained when the follow-up source read fails",
        );
        assert.equal(await count(page, "Synthetic food save calls"), beforeConfirmedSave + 1);
        assert.ok(
          !(await editor.innerText()).includes("This save may have succeeded"),
          "a confirmed save is not labelled as uncertain",
        );
        assert.equal(
          await publish.isDisabled(),
          true,
          "fresh source verification is required for another review",
        );
        assert.equal(await ingredients.inputValue(), draft);
        await editor.getByRole("button", { name: "Reload saved record", exact: true }).click();
        await waitFor(
          async () =>
            (await editor.innerText()).includes("Reviewed base dish") &&
            (await editor
              .getByRole("button", { name: "Save as draft / withdraw review", exact: true })
              .isEnabled()),
          "reviewed save and current source read complete",
        );
        assert.equal(await ingredients.inputValue(), draft);

        // An unchanged reviewed document still needs protection while withdrawal is pending.
        await page.getByRole("button", { name: "Hold next food save", exact: true }).click();
        await page.getByRole("button", { name: "Simulate lost food reply", exact: true }).click();
        const writesBefore = await count(page, "Synthetic food save calls");
        await editor
          .getByRole("button", { name: "Save as draft / withdraw review", exact: true })
          .click();
        await waitFor(
          async () => (await page.getByLabel("Synthetic save held").textContent()) === "yes",
          "synthetic transport holds the pending write",
        );
        await page.getByRole("button", { name: "Products & choices", exact: true }).click();
        assert.equal(
          await ingredients.isVisible(),
          true,
          "pending write is protected even with no dirty fields",
        );
        await page.getByRole("button", { name: "Release held food save", exact: true }).click();
        await waitFor(
          async () => (await editor.innerText()).includes("This save may have succeeded"),
          "lost acknowledgement is explicit",
        );
        const readsBefore = await count(page, "Synthetic source reads");
        await page.getByRole("button", { name: "Refresh review queue", exact: true }).click();
        await waitFor(
          async () =>
            await page
              .getByRole("button", { name: "Refresh review queue", exact: true })
              .isEnabled(),
          "queue refresh completes while save stays uncertain",
        );
        assert.equal(
          await count(page, "Synthetic source reads"),
          readsBefore,
          "queue refresh cannot silently resolve an unknown write",
        );
        assert.equal(
          await count(page, "Synthetic food save calls"),
          writesBefore + 1,
          "lost reply does not repeat the write",
        );
        await inspect(page, "unknown-review-save");
        await page.screenshot({ path: join(output, label + "-unknown-save.png"), fullPage: true });
        await editor.getByRole("button", { name: "Reload saved record", exact: true }).click();
        await waitFor(
          async () => !(await editor.innerText()).includes("This save may have succeeded"),
          "explicit read resolves the saved withdrawal",
        );
        assert.equal(await count(page, "Synthetic food save calls"), writesBefore + 1);
        assert.match(await editor.innerText(), /Not yet reviewed/);

        await page.getByRole("button", { name: "Simulate wrong queue scope", exact: true }).click();
        await page.getByRole("button", { name: "Refresh review queue", exact: true }).click();
        await waitFor(
          async () => (await queue.innerText()).includes("could not be verified"),
          "mismatched actor response is rejected",
        );
        assert.equal(
          await ingredients.inputValue(),
          draft,
          "failed queue read retains independent editor",
        );
        await page.getByRole("button", { name: "Refresh review queue", exact: true }).click();
        await waitFor(
          async () => (await queue.innerText()).includes("1 matching products"),
          "queue recovers explicitly",
        );
        await editor.getByRole("button", { name: "Load food review history", exact: true }).click();
        await waitFor(
          async () => (await editor.innerText()).includes("Saved draft"),
          "withdrawal is retained in immutable history",
        );
        await inspect(page, "withdrawal-history");

        await page.goto(fixtureUrl + "?readonly=1");
        await page.getByRole("button", { name: "Food reviews", exact: true }).click();
        const readonlyQueue = page.getByRole("region", { name: "Food review queue", exact: true });
        await readonlyQueue
          .getByRole("textbox", { name: "Search food reviews", exact: true })
          .fill("review bowl");
        await readonlyQueue.getByRole("button", { name: "Search", exact: true }).click();
        await page
          .getByRole("button", {
            name: "View food information for Synthetic review bowl",
            exact: true,
          })
          .click();
        const readonlyEditor = page.getByRole("region", {
          name: "Selected food review",
          exact: true,
        });
        await waitFor(
          async () =>
            await readonlyEditor.getByRole("textbox", { name: /^Ingredients/ }).isVisible(),
          "read-only staff can inspect permitted sources",
        );
        assert.equal(
          await readonlyEditor.getByRole("textbox", { name: /^Ingredients/ }).isDisabled(),
          true,
        );
        assert.equal(
          await readonlyEditor
            .getByRole("button", { name: "Publish reviewed base-dish information", exact: true })
            .count(),
          0,
          "read-only staff have no publication action",
        );
        await readonlyEditor
          .getByRole("button", { name: "Load food review history", exact: true })
          .click();
        await waitFor(
          async () => (await readonlyEditor.innerText()).includes("retained revisions"),
          "read-only role can inspect authorised history",
        );
        await inspect(page, "read-only-reviewer");
        await page.screenshot({ path: join(output, label + "-readonly.png"), fullPage: true });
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
  "# Food-review workspace browser QA\n\n" +
    results
      .map(
        (result) =>
          `- ${result.pass ? "PASS" : "FAIL"} ${result.profile}${result.error ? ": " + result.error : ""}`,
      )
      .join("\n") +
    "\n",
);
if (results.some((result) => !result.pass)) process.exitCode = 1;
