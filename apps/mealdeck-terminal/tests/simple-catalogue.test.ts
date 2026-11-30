import assert from "node:assert/strict";
import { test } from "node:test";
import { TerminalApi } from "../src/api/client";
import { catalogueSchema } from "../src/api/catalogue";
import {
  addLaunchPick,
  findLaunchMenuItem,
  launchMenuPickDisplayPrice,
  LAUNCH_MENU_PRICE_REVISION,
} from "../src/menu";
import { unavailableCatalogueBrands } from "./catalogue-fixture";

const sku = "md-simple-11111111-1111-4111-8111-111111111111";
function currentCatalogue() {
  const brands = unavailableCatalogueBrands();
  const desserts = brands
    .find((brand) => brand.id === "tavo-chicken")!
    .sections.find((section) => section.id === "desserts")!;
  desserts.items.push({
    id: sku,
    name: "Fixture simple dessert",
    description: "Reviewed fixture description",
    pricePence: 525,
    available: true,
    optionGroupIds: [],
    availableOptionIds: [],
    replacementPricePence: null,
    sourceRefs: [],
    publication: {
      version: 1,
      kind: "simple",
      brandId: "tavo-chicken",
      sectionId: "desserts",
      revision: 2,
    },
    foodInformation: {
      status: "reviewed",
      serving: "One fixture portion",
      ingredients: "Fixture ingredient",
      contains: [],
      mayContain: [],
      crossContact: "Ask staff for individual advice",
      reviewedAt: "2026-11-30T11:00:00Z",
    },
  });
  return {
    catalogueVersion: 2 as const,
    priceRevision: LAUNCH_MENU_PRICE_REVISION,
    notice: "Review the canonical kitchen total before collecting payment.",
    brands,
  };
}

test("v2 native catalogue preserves current availability, simple publication and live prices", () => {
  const raw = currentCatalogue();
  const parsed = catalogueSchema.parse(raw);
  const found = findLaunchMenuItem("tavo-chicken", sku, parsed.brands)!;
  assert.equal(found.item.publication?.revision, 2);
  assert.equal(found.item.available, true);
  assert.equal(found.item.pricePence, 525);
  assert.equal(found.item.foodInformation?.status, "reviewed");
  assert.deepEqual(found.item.availableOptionIds, []);
  assert.equal(found.item.replacementPricePence, null);
  const picks = addLaunchPick([], "tavo-chicken", sku, {}, 2, [], parsed.brands);
  assert.equal(picks.length, 1);
  assert.equal(launchMenuPickDisplayPrice(picks[0]!, parsed.brands).itemsSubtotalPence, 1050);
  const staticItem = findLaunchMenuItem(
    "tavo-chicken",
    "tavo-chicken-desserts-biscoff-milkcake",
    parsed.brands,
  )!;
  assert.equal(staticItem.item.available, false);
  assert.equal(staticItem.item.pricePence, null);
});

test("native simple identity cannot gain variants, replacements, source references or another brand", () => {
  const raw = currentCatalogue();
  const original = findLaunchMenuItem("tavo-chicken", sku, raw.brands)!.item;
  const mutations: Record<string, unknown>[] = [
    { publication: undefined },
    { publication: { ...original.publication, brandId: "moktl" } },
    { publication: { ...original.publication, sectionId: "sides" } },
    { publication: { ...original.publication, injected: true } },
    { id: "arbitrary-product" },
    { optionGroupIds: ["injected-group"] },
    { priceVariants: [] },
    { replacementPricePence: 0 },
    { replacementLabel: "Included drink" },
    { availableOptionIds: ["injected"] },
    { sourceRefs: ["unverified-claim"] },
    { foodInformation: { status: "unreviewed" } },
    { available: false },
    { pricePence: null },
  ];
  for (const mutation of mutations) {
    const changed = currentCatalogue();
    Object.assign(findLaunchMenuItem("tavo-chicken", sku, changed.brands)!.item, mutation);
    assert.equal(catalogueSchema.safeParse(changed).success, false, JSON.stringify(mutation));
  }
  assert.equal(
    catalogueSchema.safeParse({ ...raw, brands: [raw.brands[0], raw.brands[0]] }).success,
    false,
  );
  assert.equal(catalogueSchema.safeParse({ ...raw, catalogueVersion: 1 }).success, false);
});

test("updated native client explicitly requests v2 and never accepts a legacy catalogue response", async () => {
  const bodies: unknown[] = [];
  const api = new TerminalApi("https://mealdeck.co.uk", async () => "fixture-token", (async (
    _url,
    options,
  ) => {
    bodies.push(JSON.parse(String(options?.body)));
    return Response.json(currentCatalogue());
  }) as typeof fetch);
  assert.equal((await api.catalogue()).catalogueVersion, 2);
  assert.deepEqual(bodies, [{ action: "catalogue", catalogueVersion: 2 }]);
  const legacy = new TerminalApi(
    "https://mealdeck.co.uk",
    async () => "fixture-token",
    (async () => {
      const { catalogueVersion: _version, ...payload } = currentCatalogue();
      return Response.json(payload);
    }) as typeof fetch,
  );
  await assert.rejects(() => legacy.catalogue(), { code: "invalid_response" });
});
