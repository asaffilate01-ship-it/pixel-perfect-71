import { describe, expect, test } from "bun:test";
import { launchMenuBrands, LAUNCH_MENU_PRICE_REVISION } from "../src/lib/launch-menu-catalogue";
import { normaliseCheckoutSelection } from "../src/lib/mealdeck-checkout-selection";
import { createPaymentClients } from "../src/lib/mealdeck-payment-server-core";
import {
  sanitizePublicMenuSnapshot,
  readPublicMenuSnapshot,
} from "../src/lib/mealdeck-public-menu.server";
import {
  normalisePublishedCheckoutSelection,
  readSimpleCheckoutProducts,
} from "../src/lib/mealdeck-simple-products.server";
import {
  SIMPLE_PRODUCT_SECTIONS,
  isSimpleProductSku,
  parseSimpleProductPublication,
} from "../src/lib/mealdeck-simple-products";
import { handleTerminalRequest } from "../src/lib/mealdeck-terminal.server";

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { tenantId: uid(1), locationId: uid(2) };
const sku = `md-simple-${uid(3)}`;
const env = {
  MEALDECK_SUPABASE_URL: "https://simplefixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_simple_fixture_public",
  MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_simple_fixture_server",
  MEALDECK_TENANT_ID: scope.tenantId,
  MEALDECK_LUTON_LOCATION_ID: scope.locationId,
};
const publication = {
  version: 1 as const,
  kind: "simple" as const,
  brandId: "skorch-burgers" as const,
  sectionId: "sides",
  revision: 1,
};
const product = {
  sku,
  brandId: publication.brandId,
  sectionId: publication.sectionId,
  revision: 1,
};
const foodInformation = {
  status: "reviewed",
  serving: "Synthetic test portion",
  ingredients: "Synthetic test ingredients",
  contains: ["milk"],
  mayContain: [],
  crossContact: "Synthetic shared preparation assessment",
  reviewedAt: "2026-11-30T12:00:00Z",
};
const publicItem = {
  sku,
  name: "Synthetic simple dish",
  description: "Synthetic test product",
  pricePence: 725,
  options: {},
  replacementPricePence: null,
  publication,
  foodInformation,
};
const snapshot = () => ({
  available: true,
  checkedAt: "2026-11-30T12:01:00Z",
  items: [publicItem],
});
const pick = { brandId: publication.brandId, itemId: sku, quantity: 2, selections: {} };
const input = () => ({
  action: "quote",
  fulfilment: "pickup",
  picks: [pick],
  packing: { cutleryRequested: true, separateBags: false, bagCount: 1, allocations: [] },
});
const registry = () => ({ version: 1, ...scope, products: [product] });

describe("simple publication identity and public boundaries", () => {
  test("simple publication supports the reviewed sections and excludes the configurable Munch Boxes", () => {
    expect(SIMPLE_PRODUCT_SECTIONS).toEqual(
      Object.fromEntries(
        launchMenuBrands.map((brand) => [brand.id, brand.sections.filter(section => !(brand.id === "loadd" && section.id === "munch-boxes")).map(section => section.id)]),
      ),
    );
    expect(isSimpleProductSku(sku)).toBe(true);
    for (const bad of [
      sku.toUpperCase(),
      sku + "-extra",
      "md-simple-" + uid(3).replace("4000", "5000"),
      uid(3),
    ])
      expect(isSimpleProductSku(bad)).toBe(false);
    expect(parseSimpleProductPublication(publication)).toEqual(publication);
    for (const bad of [
      { ...publication, pricePence: 1 },
      { ...publication, revision: 0 },
      { ...publication, sectionId: "other" },
      { ...publication, brandId: "other" },
      { ...publication, kind: "meal" },
    ])
      expect(parseSimpleProductPublication(bad)).toBeNull();
  });

  test("public API projects only reviewed simple products without private authority fields", () => {
    const safe = sanitizePublicMenuSnapshot({
      ...snapshot(),
      tenantId: scope.tenantId,
      items: [
        {
          ...publicItem,
          internalId: uid(8),
          supplierEvidence: "PRIVATE",
          foodInformation: { ...foodInformation, evidence: "PRIVATE" },
        },
      ],
    });
    expect(safe.items[0]).toEqual(publicItem);
    expect(JSON.stringify(safe)).not.toMatch(/PRIVATE|internalId|tenantId/);
    for (const mutation of [
      { publication: undefined },
      { publication: { ...publication, costPence: 4 } },
      { options: { injected: { pricePence: 0, available: true } } },
      { replacementPricePence: 100 },
      { replacementLabel: "Upgrade" },
      { foodInformation: { status: "unreviewed" } },
      { sku: "private-draft" },
    ])
      expect(() =>
        sanitizePublicMenuSnapshot({ ...snapshot(), items: [{ ...publicItem, ...mutation }] }),
      ).toThrow();
    const tooMany = Array.from({ length: 101 }, (_, i) => ({
      ...publicItem,
      sku: `md-simple-${uid(100 + i)}`,
    }));
    expect(() => sanitizePublicMenuSnapshot({ ...snapshot(), items: tooMany })).toThrow();
  });

  test("only a missing publication function permits food-only fallback", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return calls.length === 1
        ? Response.json({ code: "PGRST202" }, { status: 404 })
        : Response.json({ ...snapshot(), items: [] });
    }) as typeof fetch;
    expect((await readPublicMenuSnapshot(env, fetcher)).items).toEqual([]);
    expect(calls.map((url) => url.split("/").at(-1))).toEqual([
      "mealdeck_public_menu_with_publications",
      "mealdeck_public_menu_with_food_information",
    ]);
    for (const code of ["42501", "XX000"]) {
      let count = 0;
      await expect(
        readPublicMenuSnapshot(env, (async () => {
          count++;
          return Response.json({ code }, { status: 400 });
        }) as typeof fetch),
      ).rejects.toThrow();
      expect(count).toBe(1);
    }
  });
});

describe("current server registry is required for new simple selections", () => {
  const client = (value: unknown, calls: Record<string, unknown>[] = []) =>
    createPaymentClients(env, (async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toEndWith("/rpc/mealdeck_checkout_simple_products");
      expect(new Headers(init?.headers).get("apikey")).toBe(env.MEALDECK_CHECKOUT_SERVER_KEY);
      calls.push(JSON.parse(String(init?.body)));
      return Response.json(value);
    }) as typeof fetch)!.service;

  test("bare IDs and browser metadata cannot grant publication; trusted registry gives price-free lines", async () => {
    expect(() => normaliseCheckoutSelection(input(), scope.tenantId)).toThrow();
    await expect(
      normalisePublishedCheckoutSelection({ ...input(), publication }, scope, client(registry())),
    ).rejects.toThrow();
    const calls: Record<string, unknown>[] = [];
    const canonical = await normalisePublishedCheckoutSelection(
      input(),
      scope,
      client(registry(), calls),
    );
    expect(calls).toEqual([
      { p_tenant: scope.tenantId, p_location: scope.locationId, p_skus: [sku] },
    ]);
    expect(canonical.lines).toEqual([
      { lineId: "line-1", parentLineId: null, sku, quantity: 2, modifiers: [], attachment: null },
    ]);
    expect(canonical.packingPlan.bags[0]!.allocations).toEqual([{ lineId: "line-1", quantity: 2 }]);
    expect(JSON.stringify(canonical)).not.toMatch(/pricePence|revision|sectionId|Synthetic/);
    expect(canonical.requestHash).toBe(
      normaliseCheckoutSelection(input(), scope.tenantId, [product]).requestHash,
    );
  });

  test("missing, ambiguous, wrong-scope and structurally unsupported registry results fail closed", async () => {
    for (const bad of [
      null,
      { ...registry(), products: [] },
      { ...registry(), tenantId: uid(9) },
      { ...registry(), locationId: uid(9) },
      { ...registry(), products: [product, product] },
      { ...registry(), products: [{ ...product, sku: `md-simple-${uid(9)}` }] },
      { ...registry(), products: [{ ...product, pricePence: 1 }] },
      { ...registry(), products: [{ ...product, sectionId: "unapproved" }] },
    ])
      await expect(
        normalisePublishedCheckoutSelection(input(), scope, client(bad)),
      ).rejects.toThrow();
    for (const mutation of [
      { brandId: "souvano" },
      { selections: { ignored: [] } },
      {
        crossSelections: [
          {
            slot: "drink",
            mode: "extra",
            brandId: "moktl",
            itemId: "moktl-mocktail-lounge-mojito",
          },
        ],
      },
    ])
      await expect(
        normalisePublishedCheckoutSelection(
          { ...input(), picks: [{ ...pick, ...mutation }] },
          scope,
          client(registry()),
        ),
      ).rejects.toThrow();
  });

  test("existing source selections make no registry request and retain exact canonical hashes", async () => {
    const existing = {
      ...input(),
      picks: [{ ...pick, itemId: "skorch-burgers-beef-smash-deck-the-ace" }],
    };
    const calls: Record<string, unknown>[] = [];
    expect(await normalisePublishedCheckoutSelection(existing, scope, client(null, calls))).toEqual(
      normaliseCheckoutSelection(existing, scope.tenantId),
    );
    expect(await readSimpleCheckoutProducts([], scope, client(null, calls))).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("Terminal catalogue capability negotiation", () => {
  async function request(body: unknown, menuFailure = false) {
    const calls: string[] = [];
    const fetcher = (async (url: RequestInfo | URL) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      if (path === "/auth/v1/user")
        return Response.json({
          id: uid(10),
          email: "synthetic@example.invalid",
          email_confirmed_at: "2026-11-01T12:00:00Z",
          is_anonymous: false,
        });
      if (path.endsWith("mealdeck_terminal_authorize"))
        return Response.json({ authorized: true, ...scope });
      if (path.endsWith("mealdeck_public_menu_with_publications"))
        return menuFailure
          ? Response.json({ code: "XX000", message: "PRIVATE" }, { status: 500 })
          : Response.json(snapshot());
      throw new Error("Unexpected fixture transport");
    }) as typeof fetch;
    const response = await handleTerminalRequest(
      new Request("https://mealdeck.co.uk/api/terminal", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://mealdeck.co.uk",
          Authorization: "Bearer " + "s".repeat(48),
        },
        body: JSON.stringify(body),
      }),
      env,
      fetcher,
    );
    return { response, body: await response.json(), calls };
  }
  test("installed legacy clients keep their original response without a publication read", async () => {
    const result = await request({ action: "catalogue" });
    expect(result.response.status).toBe(200);
    expect(result.body.brands).toEqual(launchMenuBrands);
    expect(result.body.priceRevision).toBe(LAUNCH_MENU_PRICE_REVISION);
    expect(result.body.catalogueVersion).toBeUndefined();
    expect(result.calls).toHaveLength(2);
  });
  test("version two uses the live public projection and fails closed on an installed read error", async () => {
    const result = await request({ action: "catalogue", catalogueVersion: 2 });
    expect(result.response.status).toBe(200);
    expect(result.body.catalogueVersion).toBe(2);
    const brands = result.body.brands as typeof launchMenuBrands;
    const found = brands
      .flatMap((brand) => brand.sections.flatMap((section) => section.items))
      .find((item) => item.id === sku);
    expect(found).toMatchObject({
      name: publicItem.name,
      pricePence: 725,
      available: true,
      publication,
      optionGroupIds: [],
    });
    const failed = await request({ action: "catalogue", catalogueVersion: 2 }, true);
    expect(failed.response.status).toBe(503);
    expect(JSON.stringify(failed.body)).not.toContain("PRIVATE");
    expect(failed.calls.filter((path) => path.includes("public_menu"))).toHaveLength(1);
    const unsupported = await request({ action: "catalogue", catalogueVersion: 3 });
    expect(unsupported.response.status).toBe(400);
    expect(unsupported.calls).toEqual([]);
  });
});
