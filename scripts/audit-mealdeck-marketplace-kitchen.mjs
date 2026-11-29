/** GitHub disposable UI fixture only: no production session or provider request. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const origin = "http://127.0.0.1:4173";
const packageDir = process.env.MEALDECK_BROWSER_QA_PACKAGES;
if (!packageDir) throw new Error("Set the isolated MEALDECK_BROWSER_QA_PACKAGES tool directory.");
const require = createRequire(join(resolve(packageDir), "package.json"));
const { chromium, webkit } = require("playwright");
const axePath = require.resolve("axe-core/axe.min.js");
const output = resolve("marketplace-kitchen-qa-results");
await mkdir(output, { recursive: true });
const profiles = [
  { name: "small-mobile", width: 320, height: 568, touch: true },
  { name: "mobile", width: 390, height: 844, touch: true },
  { name: "tablet", width: 768, height: 1024, touch: true },
  { name: "desktop", width: 1440, height: 900, touch: false },
];
const results = [];
async function waitFor(condition, message) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(message);
}
async function layout(page, phase) {
  const overflowing = await page.evaluate(() => [...document.querySelectorAll("main, article, section, li, button")]
    .filter(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1);
    }).map(el => ({ tag: el.tagName, label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 100) })));
  assert.deepEqual(overflowing, [], `${phase}: content must fit without clipping or horizontal scrolling`);
  await page.addScriptTag({ path: axePath });
  const findings = await page.evaluate(async () => {
    const result = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } });
    return result.violations.map(item => ({ id: item.id, impact: item.impact, nodes: item.nodes.map(node => node.target) }));
  });
  assert.deepEqual(findings, [], `${phase}: accessible ticket controls and status`);
}
async function historyChecks(page, label) {
  assert.equal(await page.getByLabel("Synthetic history reads", { exact: true }).innerText(), "0", "History is not fetched before it opens");
  await page.getByRole("button", { name: "Open saved history fixture", exact: true }).click();
  const history = page.getByRole("region", { name: "Saved marketplace history", exact: true });
  const results = () => history.getByRole("list", { name: "Saved marketplace results", exact: true });
  const rows = () => results().locator(":scope > li");
  const source = () => history.getByRole("combobox", { name: "Marketplace", exact: true });
  const view = () => history.getByRole("combobox", { name: "Saved history view", exact: true });
  const reference = () => history.getByRole("textbox", { name: "Exact marketplace reference", exact: true });
  const search = () => history.getByRole("button", { name: "Search saved history", exact: true });
  const first = () => history.getByRole("button", { name: "View saved Deliveroo order HIST_%+000", exact: true });
  const release = async () => {
    await page.getByRole("button", { name: "Release delayed history", exact: true }).click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const reads = async () => Number(await page.getByLabel("Synthetic history reads", { exact: true }).innerText());
  await waitFor(async () => await rows().count() === 25, "Default history shows 25 unresolved saved records");
  assert.equal(await view().inputValue(), "needs_checking");
  assert.ok((await results().innerText()).includes("Ready acknowledgement not recorded"));
  assert.ok((await results().innerText()).includes("2020"), "History retains dates including year");
  for (const button of [search(), first(), history.getByRole("button", { name: "Older results", exact: true })]) {
    const box = await button.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, "History controls have 44px targets");
  }
  await layout(page, "saved-history-list");
  await page.screenshot({ path: join(output, label + "-saved-history-list.png"), fullPage: true });
  await history.getByRole("button", { name: "Older results", exact: true }).click();
  await waitFor(async () => await rows().count() === 5, "History retrieves the next five rows");
  assert.equal(await first().count(), 0, "Keyset pagination does not repeat the first record");
  assert.match(await page.getByLabel("Synthetic history cursor", { exact: true }).innerText(), /\.123456Z$/, "Paging preserves the original microseconds");
  assert.equal(await history.getByRole("button", { name: "Older results", exact: true }).isDisabled(), true);
  await history.getByRole("button", { name: "Back to newest results", exact: true }).click();
  await waitFor(async () => await rows().count() === 25, "History returns to the newest matching page");
  await first().focus();
  await page.keyboard.press("Enter");
  const saved = history.getByRole("article", { name: "Saved Deliveroo order HIST_%+000", exact: true });
  await saved.waitFor();
  for (const text of ["Stir-Fry Doner", "2×", "Included side · Rice", "Doner flavour · Medium", "Keep the selected side with each main.", "Additional fries", "Saved source: Cancelled", "Packing recorded", "Ready request saved — acknowledgement not recorded", "2020"])
    assert.ok((await saved.innerText()).includes(text), `Saved detail retains original evidence: ${text}`);
  assert.equal(await saved.getByRole("button").count(), 0, "Historical detail contains no preparation, resend or provider controls");
  assert.ok(!(await saved.innerText()).includes("Sending ready signal"));
  assert.ok(!(await saved.innerText()).includes("Confirmed for kitchen preparation"));
  assert.ok((await history.getByRole("region", { name: "Saved marketplace acceptance", exact: true }).innerText()).includes("Acceptance confirmation saved from Deliveroo"));
  await layout(page, "saved-history-detail");
  await page.screenshot({ path: join(output, label + "-saved-history-detail.png"), fullPage: true });
  await history.getByRole("button", { name: "Back to saved results", exact: true }).click();
  await waitFor(async () => await first().evaluate(element => document.activeElement === element), "Closing detail restores the originating result's focus");

  await reference().fill("hist_%+000");
  assert.equal(await results().count(), 0, "Editing filters clears previous saved records immediately");
  await search().click();
  await waitFor(async () => (await history.innerText()).includes("No saved orders need checking"), "Reference matching is exact and case-sensitive");
  await reference().fill("HIST_%+000");
  await search().click();
  await waitFor(async () => await rows().count() === 1, "Literal punctuation in a reference does not act as a wildcard");
  await source().selectOption("just_eat");
  await reference().fill("");
  await search().click();
  await waitFor(async () => await rows().count() === 10, "Just Eat source filtering returns its saved records");
  assert.equal(await results().getByRole("button", { name: /^View saved Just Eat order / }).count(), 10);
  assert.equal(await results().getByRole("button", { name: /^View saved Deliveroo order / }).count(), 0);

  // A request may still finish after cancellation. Its old filter result must
  // never replace the newly requested source's results.
  await page.getByRole("button", { name: "Delay history lists", exact: true }).click();
  await source().selectOption("deliveroo");
  let before = await reads();
  await search().click();
  await waitFor(async () => await reads() > before, "Synthetic list request is pending");
  await source().selectOption("uber_eats");
  await page.getByRole("button", { name: "Delay history lists", exact: true }).click();
  await search().click();
  await waitFor(async () => await rows().count() === 10, "New source filter loads while the old response is held");
  await release();
  assert.equal(await source().inputValue(), "uber_eats");
  // Visual platform badges are uppercase in the real stylesheet. Assert the
  // exact accessible source labels, including the absence of old-filter rows.
  assert.equal(await results().getByRole("button", { name: /^View saved Uber Eats order / }).count(), 10);
  assert.equal(await results().getByRole("button", { name: /^View saved Deliveroo order / }).count(), 0, "Late old-filter data stays discarded");

  await page.getByRole("button", { name: "Delay history details", exact: true }).click();
  before = await reads();
  await results().getByRole("button", { name: /^View saved/ }).first().click();
  await waitFor(async () => await reads() > before, "Synthetic detail request is pending");
  await history.getByRole("button", { name: "Back to saved results", exact: true }).click();
  await release();
  assert.equal(await history.getByRole("region", { name: "Saved marketplace order detail", exact: true }).count(), 0, "A closed detail cannot be restored by a late response");
  assert.equal(await rows().count(), 10);
  await page.getByRole("button", { name: "Delay history details", exact: true }).click();

  await page.getByRole("button", { name: "Delay history lists", exact: true }).click();
  await source().selectOption("all");
  before = await reads();
  await search().click();
  await waitFor(async () => await reads() > before, "Old-kitchen list request is pending");
  await page.getByRole("button", { name: "Switch history kitchen", exact: true }).click();
  await page.getByRole("button", { name: "Delay history lists", exact: true }).click();
  await history.getByRole("button", { name: "Reset history filters", exact: true }).click();
  await waitFor(async () => (await history.innerText()).includes("No saved orders need checking"), "Changed kitchen loads its own empty saved history");
  await release();
  assert.equal(await results().count(), 0, "Late responses cannot restore records from the previous kitchen");
  assert.equal(await history.getByRole("article").count(), 0);
  await page.getByRole("button", { name: "Switch history kitchen", exact: true }).click();
  await waitFor(async () => await rows().count() === 25, "Returning to the first kitchen begins a fresh default search");
  assert.equal(await reference().inputValue(), "");
  assert.equal(await source().inputValue(), "all");

  await page.getByRole("button", { name: "Delay history details", exact: true }).click();
  before = await reads();
  await first().click();
  await waitFor(async () => await reads() > before, "Pending detail exists before closing history");
  await page.getByRole("button", { name: "Close saved history fixture", exact: true }).click();
  await release();
  assert.equal(await history.count(), 0, "Closed history retains no rendered private records");
  await page.getByRole("button", { name: "Delay history details", exact: true }).click();
  await page.getByRole("button", { name: "Open saved history fixture", exact: true }).click();
  await waitFor(async () => await rows().count() === 25, "Reopening history starts a fresh first page");
  assert.equal(await history.getByRole("region", { name: "Saved marketplace order detail", exact: true }).count(), 0);
  await layout(page, "saved-history-recovery");
}
for (const [engineName, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  const browser = await engine.launch();
  try {
    for (const profile of profiles) {
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        hasTouch: profile.touch, reducedMotion: "reduce", locale: "en-GB", timezoneId: "Europe/London",
      });
      const apiRequests = [];
      const errors = [];
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) {
          apiRequests.push(url.pathname);
          return route.abort();
        }
        return route.continue();
      });
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.message));
      const label = engineName + "-" + profile.name;
      try {
        await page.goto(origin + "/tests/fixtures/marketplace/__marketplace-qa.html", { waitUntil: "networkidle" });
        const card = page.getByRole("article", { name: "Deliveroo order 00AB-19", exact: true });
        await card.waitFor({ state: "visible" });
        const main = () => card.getByRole("button", { name: /^(Mark|Unmark) all 2 × Stir-Fry Doner prepared$/ });
        const extra = () => card.getByRole("button", { name: /^(Mark|Unmark) all 1 × Additional fries prepared$/ });
        const pack = () => card.getByRole("button", { name: "Confirm all food packed", exact: true });
        assert.equal(await pack().isDisabled(), true);
        for (const text of ["2×", "Stir-Fry Doner", "Included side · Rice", "Doner flavour · Medium", "Keep the selected side with each main.", "Additional fries"])
          assert.ok((await card.innerText()).includes(text), `Complete purchased food remains visible: ${text}`);
        for (const button of [main(), extra(), pack()]) {
          const box = await button.boundingBox();
          assert.ok(box && box.width >= 44 && box.height >= 44, "Food and packing targets are at least 44px");
        }
        const jet = page.getByRole("article", { name: "Just Eat order 00062-JE", exact: true });
        assert.equal(await jet.getByRole("button", { name: /^Mark all/ }).count(), 2);
        for (const button of await jet.getByRole("button").all()) assert.equal(await button.isDisabled(), true);
        assert.ok((await jet.innerText()).includes("Review in Just Eat"));
        const uber = page.getByRole("article", { name: "Uber Eats order 00031-UE", exact: true });
        assert.equal(await uber.getByRole("button").count(), 0);
        assert.ok((await uber.innerText()).includes("Uber Eats merchant app"));
        const cancelled = page.getByRole("article", { name: "Deliveroo order CANCELLED-ROO", exact: true });
        assert.ok((await cancelled.innerText()).includes("Ready signal acknowledged by Deliveroo"));
        assert.ok((await cancelled.innerText()).includes("Cancelled — do not prepare or hand over"));
        assert.equal(await cancelled.getByRole("button").count(), 0);
        await layout(page, "initial");
        await page.screenshot({ path: join(output, label + "-initial.png"), fullPage: true });

        await page.getByRole("button", { name: "Show stale board", exact: true }).click();
        assert.equal(await main().isDisabled(), true);
        assert.equal(await pack().isDisabled(), true);
        await page.getByRole("button", { name: "Restore fresh board", exact: true }).click();
        await main().focus();
        await page.keyboard.press("Space");
        await waitFor(async () => await main().getAttribute("aria-pressed") === "true", "Keyboard preparation must save the full main line");
        assert.equal(await pack().isDisabled(), true);
        if (profile.touch) await extra().tap(); else await extra().click();
        await waitFor(async () => !(await pack().isDisabled()), "Packing waits for every food line");
        await pack().focus();
        await page.keyboard.press("Enter");
        await card.getByRole("button", { name: "Reopen packing", exact: true }).waitFor();
        // Reopening a food line must invalidate the entire packing attestation.
        await main().click();
        assert.equal(await pack().isDisabled(), true);
        assert.equal(await card.getByRole("button", { name: /send ready signal/ }).count(), 0);
        await main().click();
        await pack().click();
        const send = card.getByRole("button", { name: "Food cooked and packed — send ready signal", exact: true });
        await send.focus();
        await page.keyboard.press("Enter");
        await waitFor(async () => (await card.innerText()).includes("Ready signal acknowledged by Deliveroo"), "Explicit readiness acknowledgement must remain visible");
        assert.equal(await card.getByRole("button", { name: /prepared|packing|send ready signal/ }).count(), 0);
        assert.equal(await page.getByLabel("Synthetic ready requests", { exact: true }).innerText(), "1");
        await card.getByRole("button", { name: "Refresh preparation", exact: true }).click();
        assert.equal(await page.getByLabel("Synthetic refreshes", { exact: true }).innerText(), "1");
        assert.equal(await page.getByLabel("Synthetic ready requests", { exact: true }).innerText(), "1");
        assert.ok((await card.innerText()).includes("Accepted"), "Local signal must leave the source status unchanged");
        await layout(page, "acknowledged");
        await page.screenshot({ path: join(output, label + "-acknowledged.png"), fullPage: true });

        await page.getByRole("button", { name: "Reset fixture", exact: true }).click();
        await page.getByRole("button", { name: "Use uncertain response", exact: true }).click();
        await main().click(); await extra().click(); await pack().click();
        await card.getByRole("button", { name: "Food cooked and packed — send ready signal", exact: true }).click();
        await waitFor(async () => (await card.innerText()).includes("Ready signal needs checking in Deliveroo"), "Unknown provider result must retain recovery guidance");
        assert.ok((await card.innerText()).includes("do not resend this signal"));
        assert.equal(await card.getByRole("button", { name: /prepared|packing|send ready signal/ }).count(), 0);
        await card.getByRole("button", { name: "Refresh preparation", exact: true }).click();
        assert.equal(await page.getByLabel("Synthetic ready requests", { exact: true }).innerText(), "1");
        await layout(page, "uncertain");
        await page.screenshot({ path: join(output, label + "-uncertain.png"), fullPage: true });
        await historyChecks(page, label);
        assert.equal(await page.getByLabel("Synthetic ready requests", { exact: true }).innerText(), "1", "History never dispatches another ready signal");
        assert.deepEqual(apiRequests, [], "Synthetic card callbacks never access an API");
        assert.deepEqual(errors, [], "No unhandled browser errors");
        results.push({ engine: engineName, profile: profile.name, passed: true, phases: 6, overflow: 0, accessibility: 0, providerRequests: 0 });
        console.log("PASS marketplace kitchen " + label);
      } catch (error) {
        await page.screenshot({ path: join(output, label + "-failure.png"), fullPage: true }).catch(() => {});
        const message = error instanceof Error ? error.message : String(error);
        results.push({ engine: engineName, profile: profile.name, passed: false, error: message });
        console.error("FAIL marketplace kitchen " + label + ": " + message);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
}
const passed = results.filter(result => result.passed).length;
await writeFile(join(output, "report.json"), JSON.stringify({ syntheticOnly: true, results }, null, 2));
await writeFile(join(output, "summary.md"), `# Marketplace kitchen browser QA\n\n${passed}/${results.length} Chromium/WebKit viewport scenarios passed. Each covers preparation plus paged saved history, complete read-only detail and stale-response recovery.\n\nSynthetic local callbacks only; no production authentication, provider requests or customer data.\n\n` + results.map(result => `- ${result.passed ? "PASS" : "FAIL"} ${result.engine} ${result.profile}${result.passed ? ": keyboard/touch preparation, packing, exact history filters, pagination, scope/detail cancellation, zero overflow and zero accessibility violations." : ": " + result.error}`).join("\n") + "\n");
assert.equal(passed, results.length, "Every marketplace kitchen scenario must pass");
