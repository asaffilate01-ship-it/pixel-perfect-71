import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { LaunchMenuBrowser } from "../src/components/menus/launch-menu-browser";
import { PwaProvider } from "../src/components/pwa-provider";
import { encodeOrderContext, readOrderContext, ORDER_CONTEXT_TTL_MS, ORDER_CONTEXT_KEY, startHomeOrder } from "../src/lib/mealdeck-order-session";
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
  test("server-rendered fulfilment controls wait for hydration and session restoration", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree: createRootRoute(),
      history: createMemoryHistory({ initialEntries: ["/menus"] }),
    });
    try {
      const html = renderToStaticMarkup(
        createElement(RouterContextProvider, {
          router,
          children: createElement(
            QueryClientProvider,
            { client },
            createElement(PwaProvider, { children: createElement(LaunchMenuBrowser) }),
          ),
        }),
      );
      const gate = html.match(
        /<section\b[^>]*data-order-flow="progressive-v1"[^>]*>[\s\S]*?<\/section>/,
      )?.[0];
      expect(gate).toBeDefined();
      expect(gate).toContain('aria-busy="true"');
      const methods = gate?.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
      expect(methods).toHaveLength(3);
      for (const [index, label] of ["Delivery", "Pickup", "Kerbside"].entries()) {
        expect(methods[index]).toContain(`<strong>${label}</strong>`);
        expect(methods[index]).toMatch(/<button\b[^>]*\bdisabled=""/);
      }
    } finally {
      client.clear();
    }
  });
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

describe("homepage fulfilment entry", () => {
  test("records a fresh method without confirming timing or retaining old postcode details", () => {
    const now = 1700000000000;
    const saved = new Map([
      [ORDER_CONTEXT_KEY, encodeOrderContext("pickup", true, now)],
      ["mealdeck-checkout-postcode-draft-v1", "LU4 8NU"],
      ["mealdeck-checkout-fulfilment-v1", "delivery"],
      ["unrelated-payment-attempt", "keep"],
    ]);
    const storage = { setItem: (key: string, value: string) => { saved.set(key, value); }, removeItem: (key: string) => { saved.delete(key); } };
    for (const method of ["delivery", "pickup", "curbside"] as const) {
      expect(startHomeOrder(storage, method, now)).toBe(true);
      expect(readOrderContext(saved.get(ORDER_CONTEXT_KEY) ?? null, now)).toEqual({method, asap: false, expiresAt: now + ORDER_CONTEXT_TTL_MS});
    }
    expect(saved.has("mealdeck-checkout-postcode-draft-v1")).toBe(false);
    expect(saved.has("mealdeck-checkout-fulfilment-v1")).toBe(false);
    expect(saved.get("unrelated-payment-attempt")).toBe("keep");
  });
  test("fails gracefully when storage is unavailable", () => {
    const blocked = { setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(startHomeOrder(blocked, "pickup")).toBe(false);
  });
});
