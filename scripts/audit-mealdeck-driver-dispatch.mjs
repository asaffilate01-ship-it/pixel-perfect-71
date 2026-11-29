/** Disposable GitHub UI fixture only. Never run against a real staff session. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const packageDir = process.env.MEALDECK_BROWSER_QA_PACKAGES;
if (!packageDir) throw new Error("Set the isolated MEALDECK_BROWSER_QA_PACKAGES tool directory.");
const require = createRequire(join(resolve(packageDir), "package.json"));
const { chromium, webkit } = require("playwright");
const axePath = require.resolve("axe-core/axe.min.js");
const origin = "http://127.0.0.1:4173";
const output = resolve("driver-dispatch-qa-results");
await mkdir(output, { recursive: true });
const profiles = [
  { name: "small-mobile", width: 320, height: 568, touch: true },
  { name: "mobile", width: 390, height: 844, touch: true },
  { name: "tablet", width: 768, height: 1024, touch: true },
  { name: "desktop", width: 1440, height: 900, touch: false },
];
const states = [
  "expired",
  "declined",
  "unassigned",
  "legacy",
  "stale",
  "future",
  "wrong_scope",
  "switched_off",
  "missing_then_stale",
  "same_version_conflict",
];
const results = [];

async function layout(page, state) {
  const overflowing = await page.evaluate(() =>
    [...document.querySelectorAll("main, article, li, button, select")]
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.width > 0 &&
          (rect.left < -1 ||
            rect.right > innerWidth + 1 ||
            element.scrollWidth > element.clientWidth + 1)
        );
      })
      .map((element) => ({
        tag: element.tagName,
        label: (element.textContent || "").trim().slice(0, 100),
      })),
  );
  assert.deepEqual(overflowing, [], state + ": no clipping or horizontal scrolling");
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
    });
    return result.violations.map((item) => ({
      id: item.id,
      impact: item.impact,
      nodes: item.nodes.map((node) => node.target),
    }));
  });
  assert.deepEqual(violations, [], state + ": accessible labels, states and controls");
}

for (const [engineName, engine] of [
  ["chromium", chromium],
  ["webkit", webkit],
]) {
  const browser = await engine.launch();
  try {
    for (const profile of profiles) {
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        hasTouch: profile.touch,
        reducedMotion: "reduce",
        locale: "en-GB",
        timezoneId: "Europe/London",
      });
      const apiRequests = [],
        errors = [];
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (/^\/(api|auth|rest)\//.test(url.pathname)) {
          apiRequests.push(url.pathname);
          return route.abort();
        }
        return route.continue();
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      const label = engineName + "-" + profile.name;
      try {
        for (const state of states) {
          await page.goto(
            origin + "/tests/fixtures/driver-dispatch/__driver-dispatch-qa.html?state=" + state,
            { waitUntil: "networkidle" },
          );
          await page.getByRole("heading", { name: "Own-driver recovery", exact: true }).waitFor();
          const count = page.getByTestId("offer-count");
          assert.equal(
            await count.innerText(),
            "Synthetic offer callbacks: 0",
            state + ": no automatic offer",
          );
          const compare = page.getByTestId("compare");
          assert.equal(
            await compare.count(),
            state === "unassigned" ? 1 : 0,
            state + ": prior assignments cannot be compared",
          );
          const choose = page.getByRole("combobox", { name: "Driver", exact: true });
          const offer = page.getByRole("button", {
            name: state === "unassigned" ? "Offer job" : "Offer again",
            exact: true,
          });
          if (["expired", "declined", "unassigned"].includes(state)) {
            assert.equal(await choose.count(), 1);
            assert.equal(
              await offer.isDisabled(),
              true,
              "An explicit available driver is required",
            );
            assert.equal(await choose.locator("option").count(), 2, "Busy driver is excluded");
            for (const control of [choose, offer]) {
              const box = await control.boundingBox();
              assert.ok(
                box && box.width >= 44 && box.height >= 44,
                "Dispatch controls have 44px targets",
              );
            }
            await choose.selectOption({ label: "Synthetic approved driver" });
            assert.equal(await offer.isEnabled(), true);
            await offer.focus();
            if (profile.touch) await offer.tap();
            else await page.keyboard.press("Enter");
            assert.equal(await count.innerText(), "Synthetic offer callbacks: 1");
            assert.equal(await choose.inputValue(), "");
            assert.equal(
              await offer.isDisabled(),
              true,
              "Callback clears the driver choice without auto resend",
            );
          } else if (["stale", "future"].includes(state)) {
            if (await offer.count()) assert.equal(await offer.isDisabled(), true);
            if (await choose.count()) assert.equal(await choose.isDisabled(), true);
            assert.ok((await page.locator("main").innerText()).includes("Refresh dispatch"));
          } else {
            assert.equal(await offer.count(), 0, state + ": no recovery action");
            assert.equal(await choose.count(), 0, state + ": no driver choice");
          }
          if (state === "wrong_scope") {
            assert.equal(await page.getByRole("article").count(), 0);
            assert.ok((await page.getByRole("alert").innerText()).includes("scope does not match"));
          }
          if (state === "legacy")
            assert.ok(
              (await page.locator("main").innerText()).includes("dispatch recovery update"),
            );
          if (["missing_then_stale", "same_version_conflict"].includes(state))
            assert.ok((await page.locator("main").innerText()).includes("Driver accepted"));
          if (state === "expired" || state === "declined") {
            await page.locator("summary").click();
            assert.ok((await page.getByRole("list").innerText()).includes("Driver declined"));
            assert.ok((await page.getByRole("list").innerText()).includes("revision 1"));
          }
          await layout(page, state);
          if (["expired", "declined", "unassigned", "stale"].includes(state))
            await page.screenshot({
              path: join(output, label + "-" + state + ".png"),
              fullPage: true,
            });
        }
        assert.deepEqual(apiRequests, [], "No backend or provider requests");
        assert.deepEqual(errors, [], "No unhandled browser errors");
        results.push({
          engine: engineName,
          profile: profile.name,
          passed: true,
          states: states.length,
          overflow: 0,
          accessibility: 0,
          providerRequests: 0,
        });
        console.log("PASS driver dispatch " + label);
      } catch (error) {
        await page
          .screenshot({ path: join(output, label + "-failure.png"), fullPage: true })
          .catch(() => {});
        const message = error instanceof Error ? error.message : String(error);
        results.push({ engine: engineName, profile: profile.name, passed: false, error: message });
        console.error("FAIL driver dispatch " + label + ": " + message);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
const passed = results.filter((result) => result.passed).length;
await writeFile(
  join(output, "report.json"),
  JSON.stringify({ syntheticOnly: true, results }, null, 2),
);
await writeFile(
  join(output, "summary.md"),
  `# Own-driver recovery browser QA\n\n${passed}/${results.length} Chromium/WebKit viewport profiles passed. Each covers ${states.length} synthetic dispatch states with keyboard/touch selection, explicit recovery and retained ownership.\n\nNo production authentication, provider requests or customer data.\n\n` +
    results
      .map(
        (result) =>
          `- ${result.passed ? "PASS" : "FAIL"} ${result.engine} ${result.profile}${result.passed ? ": zero overflow and zero accessibility violations." : ": " + result.error}`,
      )
      .join("\n") +
    "\n",
);
assert.equal(passed, results.length, "Every own-driver dispatch profile must pass");
