import { auditMenuLinks } from "./audit-menu-links.mjs";
import { auditMobileCheckout } from "./audit-mobile-checkout.mjs";
import { auditOrderDevices } from "./audit-order-devices.mjs";
/** Isolated browser QA, never a production browser, customer session or payment test. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

const origin = "http://127.0.0.1:4173";
const packageDir = process.env.MEALDECK_BROWSER_QA_PACKAGES;
if (!packageDir) throw new Error("Set MEALDECK_BROWSER_QA_PACKAGES to the isolated tool directory.");
const require = createRequire(join(resolve(packageDir), "package.json"));
const { chromium, webkit } = require("playwright");
const axePath = require.resolve("axe-core/axe.min.js");
const output = resolve("browser-qa-results");
await mkdir(output, { recursive: true });

const profiles = [
  { name: "small-mobile", width: 320, height: 568, touch: true },
  { name: "mobile", width: 390, height: 844, touch: true },
  { name: "tablet-portrait", width: 768, height: 1024, touch: true },
  { name: "tablet-medium", width: 912, height: 1190, touch: true },
  { name: "tablet-landscape", width: 1180, height: 600, touch: true },
  { name: "compact-desktop", width: 1280, height: 800, touch: false },
  { name: "desktop", width: 1440, height: 900, touch: false },
];
const routes = [
  { name: "home", path: "/" },
  { name: "menus", path: "/menus" },
  { name: "order", path: "/order" },
  { name: "offers", path: "/offers" },
  { name: "account", path: "/account" },
  { name: "play", path: "/play" },
  { name: "strategy-game", path: "/play/tray-tactics" },
  { name: "checkout", path: "/checkout" },
  { name: "closed", path: "/order" },
  { name: "overnight", path: "/order" },
];
const results = [];
const diagnostics = [];
function safeLabel(value) { return String(value).slice(0, 160).replace(/[^a-zA-Z0-9 _.,:/-]/g, "?"); }
const waitFor = async (condition, label, timeout = 7000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(label);
};

async function privacy(page, firstPage) {
  const consent = page.getByRole("dialog", { name: "MealDeck cookie preferences" });
  const reject = consent.getByRole("button", { name: "Reject optional", exact: true });
  if (firstPage) {
    // Explicitly wait for hydration in a clean context; no timing assumptions.
    await consent.waitFor({state:"visible",timeout:15000});
    await consent.getByRole("button",{name:"Customise",exact:true}).click();
    assert.ok(await consent.evaluate(el=>el.clientHeight<=innerHeight));
    const boxes=consent.getByRole("checkbox");
    assert.equal(await boxes.count(),2);
    assert.equal(await boxes.nth(0).isChecked(),false);
    assert.equal(await boxes.nth(1).isChecked(),false);
    await reject.click();
    await consent.waitFor({state:"hidden"});
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("mealdeck-cookie-consent-v1") ?? "null"));
    assert.equal(stored?.analytics, false);
    assert.equal(stored?.marketing, false);
  } else if (await consent.isVisible()) await reject.click();
}
async function navigation(page, profile) {
  if (profile.width <= 1180) {
    const trigger = page.getByRole("button", { name: "Open menu", exact: true });
    const menu = page.getByRole("navigation", { name: "Mobile navigation", exact: true });
    await trigger.click();
    await menu.waitFor({ state: "visible" });
    assert.equal(await page.getByRole("button", { name: "Close menu", exact: true }).getAttribute("aria-expanded"), "true");
    assert.equal(await menu.getByRole("link", { name: "My account & preferences" }).count(), 1);
    await waitFor(() => menu.evaluate(el => el.contains(document.activeElement)), "Opening menu should focus a link");
    assert.equal(await menu.evaluate(el => el.clientHeight <= innerHeight * 0.71), true, "Menu exceeds short-screen height");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await waitFor(() => trigger.evaluate(el => el === document.activeElement), "Escape should restore trigger focus");
    await trigger.click();
    await menu.waitFor({ state: "visible" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await menu.waitFor({ state: "hidden" });
    // CSS hides the narrow menu immediately; wait for its controlled state to
    // close as well before reversing the breakpoint (especially in WebKit).
    await waitFor(() => page.locator(".md-mobile-menu-button").getAttribute("aria-expanded").then(value => value === "false"),
      "Wide layout should close the menu state before restoring the viewport");
    await page.setViewportSize({ width: profile.width, height: profile.height });
    await trigger.waitFor({ state: "visible" });
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  } else {
    const menu = page.getByRole("navigation", { name: "Main navigation", exact: true });
    await menu.getByRole("link", { name: "My account", exact: true }).waitFor({ state: "visible" });
    await menu.getByRole("link", { name: "Play games", exact: true }).waitFor({ state: "visible" });
  }
  if (profile.width < 1024) {
    const nav = page.getByRole("navigation", { name: "Primary", exact: true });
    const order = nav.getByRole("link", { name: "Click Here to Order — browse MealDeck menus" });
    await order.waitFor({ state: "visible" });
    const box = await order.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, "Order button must have an adequate touch target");
  }
}
// Assert actual computed colours rather than relying on CSS class names.
async function assertOrderContrast(section) {
  const findings = await section.evaluate(root => {
    const parse = value => {
      const numbers = value.match(/^rgba?\(([^)]+)\)$/)?.[1].split(/[,\s/]+/).filter(Boolean).map(Number);
      return numbers && numbers.length >= 3 && numbers.every(Number.isFinite) ? numbers : null;
    };
    const luminance = rgb => rgb.slice(0,3).map(channel => {
      const v = channel/255;
      return v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4;
    }).reduce((sum, value, i) => sum + value*[0.2126,0.7152,0.0722][i],0);
    const selectors = "h1,h2,p,label,button,strong,small,input";
    const issues = [];
    for (const node of root.querySelectorAll(selectors)) {
      if (!node.getClientRects().length) continue;
      const fg = parse(getComputedStyle(node).color);
      let bg = null;
      for (let el = node; el && root.contains(el); el = el.parentElement) {
        const style = getComputedStyle(el);
        if (Number(style.opacity) < 1) issues.push("Opacity reduces ordering control contrast");
        const colour = parse(style.backgroundColor);
        if (!bg && colour && (colour[3] === undefined || colour[3] === 1)) bg = colour;
      }
      if (!fg || !bg) { issues.push("Unresolved foreground or background"); continue; }
      const values = [luminance(fg),luminance(bg)].sort((a,b)=>b-a);
      const ratio = (values[0]+0.05)/(values[1]+0.05);
      if (ratio < 4.5) issues.push(node.tagName + " contrast " + ratio.toFixed(2));
    }
    return issues;
  });
  assert.deepEqual(findings, [], "Ordering text and buttons must retain readable contrast");
}

async function progressiveOrdering(page) {
  const gate = page.locator('[data-order-flow="progressive-v1"]');
  const menu = page.locator('[data-order-menu="progressive-v1"]');
  const step = page.locator('.lm-journey [aria-current="step"]');
  const timing = page.getByRole("region", { name: "Choose order timing" });
  await gate.waitFor({ state: "visible" });
  const reset = gate.getByRole("button", { name: "Choose again", exact: true });
  if (await reset.isVisible()) await reset.click();
  await menu.waitFor({ state: "hidden" });
  assert.notEqual(await menu.getAttribute("inert"), null);
  assert.equal(await timing.isVisible(), false);
  await assertOrderContrast(gate);
  // Force the global dark theme as well, including explicit dark classes.
  const hadDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  try {
    await assertOrderContrast(gate);
  for (const method of ["Pickup", "Kerbside"]) {
    const choice = gate.getByRole("button", { name: new RegExp("^" + method) });
    await choice.click();
    try { await timing.waitFor({ state: "visible" }); }
    catch (error) { throw new Error(method + " first click did not open order timing: " + (error instanceof Error ? error.message : String(error))); }
    assert.match(await step.innerText(), /Time/i);
    await assertOrderContrast(gate);
    await assertOrderContrast(timing);
    assert.equal(await menu.isVisible(), false);
    await timing.getByRole("button", { name: /^As soon as possible/ }).click();
    await menu.waitFor({ state: "visible" });
    assert.match(await step.innerText(), /Menu/i);
    await waitFor(() => page.locator("#launch-brand-selector").evaluate(el => {
      const top = el.getBoundingClientRect().top;
      return top >= 0 && top < innerHeight;
    }), "Confirming the time should bring the menu into view");
    await assertOrderContrast(timing);
    assert.equal(await menu.getAttribute("inert"), null);
    await gate.getByRole("button", { name: "Choose again", exact: true }).click();
    await menu.waitFor({ state: "hidden" });
    assert.equal(await timing.isVisible(), false);
  }
  // Delivery is intentionally disabled by the isolated workflow environment.
  assert.equal(await gate.getByRole("button", { name: /^Delivery/ }).isDisabled(), true);
  } finally {
    await page.evaluate(previous => document.documentElement.classList.toggle("dark", previous), hadDark);
  }
}

async function auditPage(page, route, profile, engine) {
  const id = engine + "-" + profile.name + "-" + route.name;
  const entry = { id, route: route.path, width: profile.width, height: profile.height, engine, structural: "passed", accessibility: [], layout: null, metrics: null };
  try {
    // Local CI has no production kitchen. Pin the three real timing states instead
    // of assuming that the wall clock or missing credentials imply an open kitchen.
    const timingUrl = origin + "/api/checkout";
    await page.unroute(timingUrl);
    await page.route(timingUrl, request => {
      if (request.request().method() !== "GET" || request.request().headers()["x-mealdeck-advance"] !== "1")
        return request.fallback();
      const advanceOnly = route.name === "overnight";
      const closed = route.name === "closed";
      const times = ["2026-12-24T17:45:00.000Z"];
      return request.fulfill({json:{
        available:!closed, tradingControls:true, advanceOnly,
        fulfilments:closed?[]:["pickup","curbside"], scheduleEnabled:advanceOnly,
        scheduleTimes:advanceOnly?{pickup:times,curbside:times}:{},
        openingOffer:{serverNow:closed||advanceOnly?"2026-12-23T23:01:00Z":"2026-12-23T18:00:00Z"}
      }});
    });
    const response = await page.goto(origin + route.path, { waitUntil: "domcontentloaded", timeout: 30000 });
    assert.ok(response && response.status() < 400, "Page response was not successful");
    await page.locator("#mealdeck-main").waitFor({ state: "visible" });
    await page.locator("h1").first().waitFor({ state: "visible", timeout: 15000 });
    assert.ok(!/This page didn.t load|Page not found|This page needs a refresh/i.test(await page.locator("h1").first().innerText()), "Route error boundary is not a successful page");
    await privacy(page, route.name === "home");
    // No reliance on networkidle: the app may legitimately poll local availability.
    await page.evaluate(async () => { await document.fonts.ready; });
    await waitFor(() => page.locator(".md-skip-link").count().then(n => n === 1), "One skip link is required");
    assert.equal(await page.locator(".md-skip-link").getAttribute("href"), "#mealdeck-main");
    if (route.name === "home") {
      await navigation(page, profile);
      const apps = page.locator(".md-footer-apps-logos a");
      assert.deepEqual((await apps.allTextContents()).map(name => name.trim()).sort(),
        ["Deliveroo", "Just Eat", "Uber Eats"], "Restaurant links must remain readable without image hosting");
      assert.equal(await page.locator(".md-member-popup").count(), 0, "Home order choices must stay clear");
      const entry = page.getByRole("region", { name: "Start your order" });
      await entry.waitFor({state:"visible"});
      await assertOrderContrast(entry);
      for (const name of ["Delivery", "Pickup", "Kerbside"]) {
        const link = entry.getByRole("link", {name:new RegExp("^"+name)});
        const size = await link.boundingBox();
        assert.ok(size && size.width >= 44 && size.height >= 44, "Fulfilment shortcut touch target");
      }
    }
    if (route.name === "menus" || route.name === "order") await progressiveOrdering(page);
    if (route.name === "closed" || route.name === "overnight") {
      const gate = page.locator('[data-order-flow="progressive-v1"]');
      if (route.name === "closed") {
        await gate.getByText(/Kitchen opens tomorrow/).waitFor({timeout:7000});
        for (const name of ["Pickup","Kerbside"]) assert.ok(await gate.getByRole("button",{name:new RegExp("^"+name)}).isDisabled());
      } else {
        await gate.getByText(/Closed for immediate orders/).waitFor({timeout:7000});
        for (const name of ["Pickup","Kerbside"]) {
          await gate.getByRole("button",{name:new RegExp("^"+name)}).click();
          const picker=page.getByRole("combobox",{name:/Pre-order for Thursday/});
          await picker.waitFor({timeout:7000});
          assert.equal(await page.getByRole("button",{name:/^As soon as possible/}).count(),0);
          await picker.selectOption({label:"17:45"});
          await page.locator('[data-order-menu="progressive-v1"]').waitFor({state:"visible",timeout:7000});
          await gate.getByRole("button",{name:"Choose again",exact:true}).click();
        }
      }
      assert.equal(await page.getByRole("button",{name:/^As soon as possible/}).count(),0);
    }
    if (route.name === "checkout" && profile.width <= 960) await auditMobileCheckout(page);
    if (route.name === "play") {
      const summary = page.locator(".md-playbook > summary");
      await summary.waitFor({state:"visible"});
      await summary.click();
      await page.getByRole("heading", { name: "Your arcade statistics", exact: true }).waitFor({ state: "visible" });
      await summary.click();
    }
    entry.layout = await page.evaluate(() => ({
      viewportWidth: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      horizontalOverflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth,
      visibleHeadings: Array.from(document.querySelectorAll("h1")).filter(el => el.getClientRects().length > 0).length,
    }));
    // Record broad existing layout/accessibility issues for triage, rather than
    // pretending a brand-new baseline has zero violations.
    await page.addScriptTag({ path: axePath });
    const a11y = await page.evaluate(async () => {
      const report = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
      return report.violations.map(v => ({
        id: v.id, impact: v.impact, nodeCount: v.nodes.length, help: v.help,
        // Synthetic public-page diagnostics only: selectors and rule explanations,
        // never element HTML, form values, browser storage or network credentials.
        nodes: v.nodes.slice(0, 12).map(node => ({
          targets: node.target,
          failureSummary: node.failureSummary,
        })),
      }));
    });
    entry.accessibility = a11y;
    if (route.name === "home") {
      assert.deepEqual(a11y, [], "Homepage must retain its verified zero-violation accessibility baseline");
    }
    entry.metrics = await page.evaluate(() => {
      const n = performance.getEntriesByType("navigation")[0];
      return n ? { domContentLoadedMs: Math.round(n.domContentLoadedEventEnd), loadMs: Math.round(n.loadEventEnd), responseMs: Math.round(n.responseEnd - n.requestStart) } : null;
    });
    await page.screenshot({ path: join(output, id + ".png"), animations: "disabled", fullPage: false });
    if (route.name === "home") {
      await page.locator(".md-hero").screenshot({ path: join(output, id + "-hero.png"), animations: "disabled" });
      await page.getByRole("region", { name: "Start your order" }).getByRole("link", { name: /^Pickup/ }).click();
      await page.waitForURL(url => url.pathname === "/menus");
      const gate = page.locator('[data-order-flow="progressive-v1"]');
      await page.getByRole("region", { name: "Choose order timing" }).waitFor({ state: "visible" });
      assert.equal(await page.locator('[data-order-menu="progressive-v1"]').isVisible(), false);
      await gate.getByRole("button", { name: "Choose again", exact: true }).click();
      await gate.getByRole("button", { name: /^Pickup/ }).waitFor({ state: "visible" });
    }
  } catch (error) {
    entry.structural = "failed";
    entry.error = safeLabel(error instanceof Error ? error.message : error);
    try { await page.screenshot({ path: join(output, id + "-failure.png"), animations: "disabled" }); } catch {}
  }
  if (entry.error) console.error(id, entry.error);
  results.push(entry);
  console.log(entry.structural.toUpperCase() + " " + id + " | accessibility rules: " + entry.accessibility.length + " | horizontal overflow: " + (entry.layout?.horizontalOverflow ?? "unknown"));
}

// Chromium covers the full layout matrix. WebKit independently exercises
// small-phone and landscape-tablet viewport behavior. These are emulations,
// not evidence from actual iPhones/Android phones or installed PWAs.
for (const [engine, browserType, matrix] of [
  ["chromium", chromium, profiles],
  ["webkit", webkit, profiles.filter(p => p.name === "mobile" || p.name === "tablet-landscape")],
]) {
  const browser = await browserType.launch({ headless: true });
  try {
    for (const profile of matrix) {
      const context = await browser.newContext({
        viewport: { width: profile.width, height: profile.height },
        deviceScaleFactor: 1, hasTouch: profile.touch, reducedMotion: "reduce",
        locale: "en-GB", timezoneId: "Europe/London", serviceWorkers: "block",
      });
      // Only a localhost origin is allowed. No production credentials, sign-in,
      // purchase, provider calls or outbound tracking.
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        return url.origin === origin ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      page.on("pageerror", error => diagnostics.push({ engine, profile: profile.name,
        route: new URL(page.url()).pathname, kind: safeLabel(error.name), message: safeLabel(error.message) }));
      try {
        for (const route of routes) await auditPage(page, route, profile, engine);
        if (profile.name === "mobile") {
          await auditOrderDevices(context, origin);
          console.log("PASSED", engine, "kiosk search, basket review and kitchen ticket resizing");
        }
        if (profile.name === "mobile" || profile.name === "desktop") {
          const count = await auditMenuLinks(context, origin);
          console.log("PASSED", engine, profile.name, count, "previews, menu history, stock, terms and rapid location changes");
        }
      }
      finally { await context.close(); }
    }
  } finally { await browser.close(); }
}
const failed = results.filter(r => r.structural !== "passed");
const summary = { schemaVersion: 1, mode: "localhost-disposable", engineCases: results.length, passed: results.length - failed.length, failed: failed.length, results, diagnostics };
await writeFile(join(output, "report.json"), JSON.stringify(summary, null, 2) + "\n");
await writeFile(join(output, "summary.md"), [
  "# MealDeck browser acceptance",
  "Local development render; synthetic anonymous state; no production payments or credentials.",
  "Structural checks passed: " + summary.passed + "/" + summary.engineCases,
  "",
  "| Case | Structural | Overflow px | Axe rule violations |",
  "|---|---|---:|---:|",
  ...results.map(r => "| " + r.id + " | " + r.structural + " | " + (r.layout?.horizontalOverflow ?? "—") + " | " + r.accessibility.length + " |"),
  "",
  "Navigation timings are local diagnostic timings, not Core Web Vitals or a production speed score. Axe and overflow counts require triage; they do not certify accessibility.",
].join("\n") + "\n");
if (failed.length) process.exitCode = 1;
