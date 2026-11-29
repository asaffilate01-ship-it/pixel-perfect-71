import { describe, expect, test } from "bun:test";
import { encodeOrderContext, readOrderContext, ORDER_CONTEXT_TTL_MS } from "../src/lib/mealdeck-order-session";
import {
  getLaunchMenuScrollTarget,
  isLaunchMenuRoute,
  validateLaunchMenuSearch,
} from "../src/lib/launch-menu-navigation";
import { MEALDECK_MENU_PAGES } from "../src/lib/mealdeck-menu-seo";

describe("launch menu navigation", () => {
  test("uses one basket control on every menu entry path, including trailing slashes", () => {
    for (const path of [
      "/menu",
      "/menus",
      "/order",
      "/Menus/tavo-chicken",
      ...MEALDECK_MENU_PAGES.map((page) => page.path),
    ]) {
      expect(isLaunchMenuRoute(path)).toBe(true);
      expect(isLaunchMenuRoute(path + "/")).toBe(true);
    }
  });

  test("preserves general navigation on unrelated and nested routes", () => {
    for (const path of [
      "/",
      "/franchise",
      "/menu-preview",
      "/menus-other",
      "/menus/not-a-brand",
      "/menus/paratique",
      "/menus/loadd/orders",
      "/order/history",
      "/play",
      "//menus",
    ])
      expect(isLaunchMenuRoute(path)).toBe(false);
  });

  test("preserves exact brand and section choices in canonical links", () => {
    expect(
      validateLaunchMenuSearch({ brand: "tavo-chicken", section: "fried-chicken-wings" }),
    ).toEqual({
      brand: "tavo-chicken",
      section: "fried-chicken-wings",
    });
    expect(validateLaunchMenuSearch({ brand: "moktl" })).toEqual({ brand: "moktl" });
    expect(validateLaunchMenuSearch({})).toEqual({});
    expect(validateLaunchMenuSearch({ brand: "", section: "  " })).toEqual({});
  });

  test("does not forward unrelated query state or malformed menu choices", () => {
    expect(
      validateLaunchMenuSearch({
        brand: ["moktl"],
        section: 123,
        preview: "sample",
        redirect: "https://example.com",
      }),
    ).toEqual({});
    expect(
      validateLaunchMenuSearch({ brand: "loadd", section: null, fulfilment: "pickup" }),
    ).toEqual({ brand: "loadd" });
  });
  test("starts brand switches at page top on mobile and desktop", () => {
    expect(getLaunchMenuScrollTarget(undefined, "brand")).toBe("top");
    expect(getLaunchMenuScrollTarget()).toBe("top");
    expect(getLaunchMenuScrollTarget(undefined, "items")).toBe("items");
    expect(getLaunchMenuScrollTarget("wings", "brand")).toBe("items");
    expect(getLaunchMenuScrollTarget("wings", "items")).toBe("items");
  });

});

describe("bounded order preferences", () => {
  const now = 1700000000000;
  test("restores recent pickup and kerbside preferences only", () => {
    for (const method of ["pickup", "curbside"] as const) {
      expect(readOrderContext(encodeOrderContext(method, true, now), now)).toEqual({method, asap: true, expiresAt: now + ORDER_CONTEXT_TTL_MS});
    }
    expect(readOrderContext(encodeOrderContext("pickup", true, now), now + ORDER_CONTEXT_TTL_MS)).toBeNull();
  });
  test("requires a fresh server delivery check on remount", () => {
    expect(readOrderContext(encodeOrderContext("delivery", true, now), now)?.asap).toBe(false);
  });
  test("rejects legacy, malformed, and implausibly future sessions", () => {
    for (const raw of [null, "pickup", "{}", "[]", '{"version":2,"method":"dinein","asap":true,"expiresAt":1700000001000}', encodeOrderContext("pickup", true, now + 1)]) {
      expect(readOrderContext(raw, now)).toBeNull();
    }
  });
});
