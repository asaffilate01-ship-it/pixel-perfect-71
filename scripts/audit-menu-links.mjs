import assert from "node:assert/strict";

// Called only by the disposable, outbound-blocked local browser suite.
// A fresh tab keeps the other cases' order choices out of this browsing test.
export async function auditMenuLinks(context, origin) {
  assert.equal(origin, "http://127.0.0.1:4173");
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  let reads = 0;
  page.on("pageerror", error => errors.push(error.name + " " + error.message.slice(0, 110)));
  const visible = locator => locator.waitFor({ state: "visible" });
  const home = page.locator("#brands");
  const preview = page.locator(".lm-pending-menu:visible h1");
  const browse = page.locator("#browse-menu");
  const selected = name => browse.locator('button[aria-pressed="true"]').filter({ hasText: name });
  const dessert = page.locator('.md-local-menu-links a[href*="section=desserts"]').first();
  const unavailable = browse.getByText(/Desserts are currently unavailable/);
  const row = (sku, name) => ({
    sku, name, description: null, pricePence: 399, options: {}, replacementPricePence: null,
  });
  let stocked = false;
  await page.route(origin + "/api/public/menu", route => {
    reads++;
    return route.fulfill({ json: {
      available: true, checkedAt: "2026-12-23T18:00:00Z",
      items: [row("moktl-mocktail-lounge-virgin-mojito", "Virgin Mojito"),
        ...(stocked ? [row("moktl-desserts-oreo-milkcake", "Oreo Milkcake")] : [])],
    } });
  });
  // Watch for transient error screens as well as failed final destinations.
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (Array.from(document.querySelectorAll("h1")).some(h =>
        /^(404|This page didn.t load|This page needs a refresh)$/.test(h.textContent.trim())))
        sessionStorage.setItem("qa:route-error", "1");
    }).observe(document, { childList: true, subtree: true });
  });
  try {
    // The historical section appears only after hydration. Navigate home
    // from here so taps exercise the router, even on slow WebKit runners.
    await page.goto(origin + "/offers#sunday-milk-cake");
    await visible(page.getByRole("heading", { name: /Expired milk cake offer/ }));
    const brandsLink = page.locator('.md-site-footer a[href$="#brands"]');
    await brandsLink.click();
    await visible(home);
    const tiles = home.locator('.md-next-deck a');
    const names = await tiles.locator("strong").allTextContents();
    assert.ok(names.includes("Taconelle"));
    for (let i = 0; i < names.length; i++) {
      await tiles.nth(i).click();
      await visible(preview);
      assert.equal((await preview.textContent()).trim(), names[i] + " is in the next deck.");
      assert.equal(await browse.isVisible(), false);
      await page.goBack();
      await visible(home);
    }
    await page.goForward();
    await visible(preview);
    await page.locator(".lm-pending-menu:visible a").click();
    await page.waitForURL(url => url.pathname === "/menus" && !url.searchParams.has("brand"));
    await visible(page.locator('[data-menu-brand="skorch-burgers"]'));
    await visible(selected(/Skorch/i));
    await page.goBack();
    await visible(preview);
    await page.goBack();
    await visible(home);
    await dessert.click();
    await visible(unavailable);
    await visible(selected(/Moktl/i));
    await browse.getByRole("button", {name: /Skorch/i}).click();
    await page.waitForURL(url => url.pathname === "/menus/skorch-burgers");
    await visible(selected(/Skorch/i));
    await page.goBack();
    await visible(unavailable);
    stocked = true;
    await page.reload();
    await visible(browse.getByRole("heading", { name: /^Desserts$/i }));
    assert.equal(await browse.locator("select").inputValue(), "desserts");
    assert.equal(await unavailable.count(), 0);
    assert.equal(await browse.getByText("Virgin Mojito").count(), 0);

    await page.locator('.md-site-footer a[href="/offers"]').click();
    await visible(page.locator("#offers-loyalty-title"));
    assert.equal(await page.locator("#sunday-milk-cake").count(), 0);

    await brandsLink.click();
    await visible(home);
    // Three selections in the same task, while the first route is loading.
    await page.locator("#locations").evaluate(el => {
      for (const path of ["/luton", "/st-albans", "/bedford"])
        el.querySelector('a[href="' + path + '"]').click();
    });
    // The first two requests can be cancelled. Assert the final page and
    // address together instead of subscribing to an intermediate load event.
    await visible(page.locator(".md-location-hero h1").filter({ hasText: "Bedford" }));
    assert.equal(new URL(page.url()).pathname, "/bedford");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("qa:route-error")), null);
    assert.deepEqual(errors, []);
    return names.length;
  } catch (error) {
    // Local synthetic page only. Omit query strings, input values and storage.
    console.error("Menu QA", { reads, errors, view: await page.evaluate(() => ({
      path: location.pathname,
      brand: document.querySelector("[data-menu-brand]")?.getAttribute("data-menu-brand"),
      headings: Array.from(document.querySelectorAll("h1")).map(el => el.textContent.slice(0, 80)),
      status: document.querySelector(".lm-public-menu-status")?.textContent,
      browse: document.querySelector("#browse-menu")?.textContent.slice(0, 280),
    })).catch(() => null) });
    throw error;
  } finally {
    await page.close();
  }
}
