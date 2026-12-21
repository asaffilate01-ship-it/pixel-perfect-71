"""Browser audit of the Luton marketplace panel against a disposable fixture server.
Every /api/ops/hubrise request is answered here; nothing reaches a provider."""
import asyncio, json, re, datetime, sys
from playwright.async_api import async_playwright, expect

URL = "http://127.0.0.1:4174/tests/fixtures/luton-market/__luton-market-qa.html"
VENDOR = re.compile(r"hub\s*rise|175yq|1jrrr|HUBRISE_|MEALDECK_[A-Z_]{4,}", re.I)
now = lambda: datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
order = lambda id="t1": {"id": id, "channel": "Uber Eats", "status": "new", "created": now(), "service": "delivery",
                 "courier": "unconfirmed", "steps": [], "items": ["1 × Burger"], "totals": ["Total 12.00 GBP"],
                 "via": "callback", "seen": now()}

async def session(browser, mode, query="", viewport=None):
    context = await browser.new_context(viewport=viewport or {"width": 1280, "height": 1800})
    page = await context.new_page()
    state = {"mode": mode, "lists": 0, "inflight": 0, "max_inflight": 0, "actions": [], "errors": []}
    page.on("pageerror", lambda e: state["errors"].append(str(e)))
    async def answer(route):
        action = json.loads(route.request.post_data or "{}").get("action")
        state["actions"].append(action)
        if action == "market_list":
            state["lists"] += 1; state["inflight"] += 1
            state["max_inflight"] = max(state["max_inflight"], state["inflight"])
            await asyncio.sleep(0.25)
            state["inflight"] -= 1
        m = state["mode"]
        if m == "down":
            return await route.fulfill(status=503, json={"error": True, "reason": "temporary"})
        if m == "offline":
            return await route.abort()
        if action == "market_list":
            if m == "pending": return await route.fulfill(json={"configured": False, "reason": "not_configured", "v": 2})
            if m == "disconnected": return await route.fulfill(json={"configured": False, "reason": "not_connected", "v": 2})
            if m == "denied": return await route.fulfill(status=403, json={"error": True})
            return await route.fulfill(json={"orders": [] if m == "empty" else [order(), order("t2")] if m == "second" else [order()], "write": False,
                                             "sources": ["Uber Eats"], "v": 3 if m == "newer" else 2})
        if action == "market_status":
            return await route.fulfill(json={"connection": "verified", "notifications": "registered", "v": 2})
        if action == "market_recover":
            return await route.fulfill(json={"ok": True, "checked": 0})
        await route.fulfill(status=403, json={"error": True})
    await page.route("**/api/ops/hubrise", answer)
    await page.goto(URL + query)
    return page, state

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        try:
            # 1. Setup pending is stated plainly, keeps a refresh button, and manual refresh recovers.
            page, s = await session(browser, "pending")
            panel = page.get_by_role("region").or_(page.locator("section")).first
            await expect(page.get_by_text("still being set up for this kitchen")).to_be_visible()
            await expect(page.get_by_text("Setup pending", exact=True)).to_be_visible()
            await expect(page.get_by_text("No active marketplace tickets")).to_have_count(0)
            s["mode"] = "live"
            await page.get_by_role("button", name="Refresh now", exact=True).click()
            await expect(page.get_by_text("1 × Burger")).to_be_visible()
            await expect(page.get_by_text("Verified", exact=False).first).to_be_visible()
            await expect(page.get_by_text("1 active", exact=True)).to_be_visible()
            await expect(page.get_by_text("Order notifications")).to_be_visible()
            print("check 1 ok: setup pending shown, manual refresh recovers to live orders with verified status")

            # 2. A temporary error keeps the orders, says they are not updated, and recovers by itself.
            await page.evaluate("window.__marker = 'same-page'")
            s["mode"] = "down"
            await expect(page.get_by_role("alert").filter(has_text="could not be refreshed")).to_be_visible(timeout=20000)
            await expect(page.get_by_text("Not updated since")).to_be_visible()
            await expect(page.get_by_text("1 × Burger")).to_be_visible()
            await expect(page.get_by_text("not set up")).to_have_count(0)
            await expect(page.get_by_role("button", name="Refresh now", exact=True)).to_be_visible()
            s["mode"] = "live"
            await expect(page.locator("section[data-market-state='ready']")).to_be_visible(timeout=20000)
            await expect(page.get_by_text("Not updated since")).to_have_count(0)
            # An order already on screen before the outage is not announced again after it.
            await expect(page.get_by_text("new marketplace order")).to_have_count(0)
            print("check 2 ok: temporary error kept orders, flagged them, recovered automatically, no repeat alert")

            # 3. Network loss behaves the same, and returning to the screen reads at once.
            s["mode"] = "offline"
            await expect(page.locator("section[data-market-state='temporary']")).to_be_visible(timeout=20000)
            s["mode"] = "second"
            before = s["lists"]
            await page.evaluate("new Promise(r => setTimeout(r, 3100)).then(() => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('pageshow')); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')); })")
            await expect(page.locator("section[data-market-state='ready']")).to_be_visible(timeout=20000)
            assert s["lists"] > before, "returning to the screen did not read"
            # Only the order that arrived during the outage is announced, once.
            await expect(page.get_by_text("1 new marketplace order")).to_be_visible()
            await expect(page.get_by_text("2 active", exact=True)).to_be_visible()
            assert s["max_inflight"] == 1, f"overlapping reads: {s['max_inflight']}"
            print("check 3 ok: network loss recovered on return to screen; reads never overlapped")

            # 4. A newer server version asks for a reload and never reloads by itself.
            s["mode"] = "newer"
            await page.get_by_role("button", name="Refresh now", exact=True).click()
            await expect(page.get_by_text("A newer version of this screen is available.")).to_be_visible()
            await expect(page.get_by_role("button", name="Reload this screen")).to_be_visible()
            assert await page.evaluate("window.__marker") == "same-page", "page reloaded by itself"
            assert not s["errors"], s["errors"]
            text = await page.locator("body").inner_text()
            assert not VENDOR.search(text), "vendor wording on kitchen screen"
            assert "Connection settings" not in text, "owner controls shown to kitchen staff"
            print("check 4 ok: stale-version notice without reload; no vendor wording; no owner controls for staff")

            # 5. Not connected and no orders are distinct, and neither claims a receipt.
            page, s = await session(browser, "disconnected")
            await expect(page.get_by_role("alert").filter(has_text="NOT arriving on this screen")).to_be_visible()
            await expect(page.get_by_text("Not connected", exact=True)).to_be_visible()
            s["mode"] = "empty"
            await page.get_by_role("button", name="Refresh now", exact=True).click()
            await expect(page.get_by_text("Last KDS ticket", exact=True)).to_be_visible()
            await expect(page.get_by_text("None received here in the last 24 hours", exact=True)).to_be_visible()
            # One empty-state line only, and nothing that reads as "no sales".
            await expect(page.get_by_text("No active marketplace tickets")).to_have_count(1)
            await expect(page.get_by_text(re.compile(r"No marketplace orders|No active orders|None in the last 24 hours"))).to_have_count(0)
            await expect(page.get_by_text("Verified", exact=False).first).to_be_visible()
            print("check 5 ok: not connected is an alert; connected with no orders says so without claiming receipt")

            # 6. Expired sign-in and refused access are reported as access, not as setup or outage.
            page, s = await session(browser, "live", "?signedout=1")
            await expect(page.get_by_role("alert").filter(has_text="could not confirm your staff access")).to_be_visible()
            assert s["lists"] == 0
            page, s = await session(browser, "denied")
            await expect(page.get_by_role("alert").filter(has_text="could not confirm your staff access")).to_be_visible()
            await expect(page.get_by_text("Orders", exact=True)).to_be_visible()
            await expect(page.get_by_text("Not known yet")).to_be_visible()
            print("check 6 ok: expired sign-in and refused access shown as access problems with no order counts")

            # 7. Owner: one collapsed section, plain wording when opened.
            page, s = await session(browser, "live", "?owner=1")
            await expect(page.get_by_text("1 × Burger")).to_be_visible()
            details = page.locator("details")
            await expect(details).to_have_count(1)
            assert await details.evaluate("d => d.open") is False
            await page.get_by_text("Connection settings · owner only").click()
            await expect(page.get_by_role("button", name="Check settings")).to_be_visible()
            await expect(page.get_by_role("button", name="Check connection and notifications")).to_be_visible()
            assert not VENDOR.search(await page.locator("body").inner_text())
            assert await page.locator("a[href*='hubrise']").count() == 0
            print("check 7 ok: owner settings collapsed by default, plain wording, no vendor links")

            # 8. Phone layout: nothing wider than the screen in live and error states.
            for width in (320, 390):
                page, s = await session(browser, "live", "?owner=1", {"width": width, "height": 800})
                await expect(page.get_by_text("1 × Burger")).to_be_visible()
                await page.get_by_text("Connection settings · owner only").click()
                await expect(page.get_by_role("button", name="Check settings")).to_be_visible()
                for mode in ("live", "down"):
                    s["mode"] = mode
                    if mode == "down":
                        await expect(page.locator("section[data-market-state='temporary']")).to_be_visible(timeout=20000)
                    overflow = await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
                    assert overflow <= 0, f"{width}px {mode}: page overflows by {overflow}px"
                    clipped = await page.evaluate("[...document.querySelectorAll('section *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).length")
                    assert clipped == 0, f"{width}px {mode}: {clipped} elements past the edge"
                    small = await page.evaluate("[...document.querySelectorAll('section button')].filter(b => b.getBoundingClientRect().height < 40).map(b => b.textContent)")
                    assert not small, f"{width}px {mode}: small touch targets {small}"
                if width == 390:
                    await page.screenshot(path="/tmp/browser/luton-market/phone.png")
            print("check 8 ok: 320px and 390px have no overflow, clipping or small buttons, in live and error states")
        except Exception:
            try:
                print(page.url); print(await page.locator("body").aria_snapshot())
                await page.screenshot(path="/tmp/browser/luton-market/failure.png")
            except Exception: pass
            raise
        finally:
            await browser.close()

asyncio.run(main())
