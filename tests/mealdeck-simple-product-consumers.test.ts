import { describe, expect, test } from "bun:test";
import { getLaunchMenuBrand, launchMenuBrands } from "../src/lib/launch-menu-catalogue";
import {
  hydrateMealDeckPublicMenu,
  parseMealDeckPublicMenu,
  type MealDeckPublicMenuSnapshot,
} from "../src/lib/mealdeck-public-menu";
import {
  addLaunchPick,
  updateLaunchPick,
  decodeLaunchPicks,
  encodeLaunchPicks,
  findLaunchMenuItem,
  setLaunchPickQuantity,
} from "../src/lib/launch-menu-picks";
import {
  decodeTimedLaunchBasket,
  emptyTimedLaunchBasket,
  encodeTimedLaunchBasket,
  expireTimedLaunchBasket,
  LAUNCH_BASKET_TTL_MS,
  updateTimedLaunchBasket,
} from "../src/lib/launch-basket-expiration";
import { launchMenuPickDisplayPrice } from "../src/lib/launch-menu-display-prices";
import { getLaunchCrossOffers } from "../src/lib/launch-menu-upsells";
import { launchMenuItemDescriptor } from "../src/lib/launch-menu-item-descriptor";
import { findOtherBrandMenuMatches } from "../src/lib/launch-menu-search";
import {
  decodeMenuFavourites,
  encodeMenuFavourites,
  favouriteCanBeOrdered,
  resolveMenuFavourites,
  toggleMenuFavourite,
} from "../src/lib/mealdeck-menu-favourites";
import {
  advanceWhatsAppConversation,
  createWhatsAppDraft,
  normaliseWhatsAppCatalogue,
  type WhatsAppProposal,
} from "../src/lib/mealdeck-whatsapp-conversation";

const sku = "md-simple-11111111-1111-4111-8111-111111111111";
const staticSku = "tavo-chicken-desserts-biscoff-milkcake";
function snapshot(): MealDeckPublicMenuSnapshot {
  return {
    available: true,
    checkedAt: "2026-11-30T12:00:00Z",
    items: [
      {
        sku: staticSku,
        name: "Biscoff Milkcake",
        description: null,
        pricePence: 399,
        options: {},
        replacementPricePence: null,
      },
      {
        sku,
        name: "Fixture simple dessert",
        description: "A reviewed fixture product.",
        categoryName: "Current desserts",
        pricePence: 525,
        options: {},
        replacementPricePence: null,
        publication: {
          version: 1,
          kind: "simple",
          brandId: "tavo-chicken",
          sectionId: "desserts",
          revision: 3,
        },
        foodInformation: {
          status: "reviewed",
          serving: "One fixture portion",
          ingredients: "Fixture ingredient information",
          contains: ["milk"],
          mayContain: [],
          crossContact: "Ask staff about individual dietary needs.",
          reviewedAt: "2026-11-30T11:00:00Z",
        },
      },
    ],
  };
}

describe("published simple-product consumers", () => {
  test("hydrates only explicit simple publications into approved existing sections without changing source choices", () => {
    const original = JSON.stringify(launchMenuBrands);
    const live = snapshot();
    const parsed = parseMealDeckPublicMenu(live)!;
    const catalogue = hydrateMealDeckPublicMenu(parsed);
    const found = findLaunchMenuItem("tavo-chicken", sku, catalogue)!;
    expect(found.section.id).toBe("desserts");
    expect(found.section.title).toBe("Current desserts");
    expect(found.item).toMatchObject({
      available: true,
      pricePence: 525,
      optionGroupIds: [],
      sourceRefs: [],
      replacementPricePence: null,
    });
    expect(found.item.publication?.revision).toBe(3);
    expect(found.item.foodInformation?.status).toBe("reviewed");
    expect(found.item.priceVariants).toBeUndefined();
    expect(getLaunchCrossOffers(found.brand, found.item, {})).toEqual([]);
    expect(JSON.stringify(launchMenuBrands)).toBe(original);
    expect(findLaunchMenuItem("tavo-chicken", sku)).toBeUndefined();
  });

  test("reserved IDs, explicit metadata and choice-free reviewed rows must agree", () => {
    const base = snapshot();
    const simple = base.items[1]!;
    const invalid: Record<string, unknown>[] = [
      { publication: undefined },
      { sku: "tavo-unreviewed-new-item" },
      { publication: { ...simple.publication, version: 2 } },
      { publication: { ...simple.publication, revision: 0 } },
      { publication: { ...simple.publication, sectionId: "unapproved" } },
      { publication: { ...simple.publication, pricePence: 1 } },
      { options: { injected: { pricePence: 0, available: true } } },
      { replacementPricePence: 0 },
      { replacementLabel: "Included drink" },
      { foodInformation: { status: "unreviewed" } },
      { foodInformation: undefined },
      { pricePence: 1.001 },
      { pricePence: -1 },
    ];
    for (const mutation of invalid)
      expect(
        parseMealDeckPublicMenu({ ...base, items: [base.items[0], { ...simple, ...mutation }] }),
      ).toBeNull();
    expect(parseMealDeckPublicMenu({ ...base, items: [...base.items, simple] })).toBeNull();
  });

  test("live simple add/edit/merge works, injected choices and missing publication never add", () => {
    const catalogue = hydrateMealDeckPublicMenu(snapshot());
    let picks = addLaunchPick([], "tavo-chicken", sku, {}, 1, [], catalogue);
    expect(picks).toHaveLength(1);
    picks = addLaunchPick(picks, "tavo-chicken", sku, {}, 2, [], catalogue);
    expect(picks[0]!.quantity).toBe(3);
    picks = updateLaunchPick(picks, picks[0]!.key, {}, 4, [], catalogue);
    expect(picks[0]!.quantity).toBe(4);
    expect(launchMenuPickDisplayPrice(picks[0]!, catalogue).itemsSubtotalPence).toBe(2100);
    expect(addLaunchPick(picks, "tavo-chicken", sku, { injected: [] }, 1, [], catalogue)).toBe(
      picks,
    );
    expect(
      updateLaunchPick(
        picks,
        picks[0]!.key,
        {},
        4,
        [
          {
            slot: "drink",
            mode: "upgrade",
            brandId: "moktl",
            itemId: "moktl-mocktail-lounge-blue-wave",
          },
        ],
        catalogue,
      ),
    ).toBe(picks);
    expect(addLaunchPick([], "tavo-chicken", sku, {})).toEqual([]);
    expect(addLaunchPick([], "skorch-burgers", sku, {}, 1, [], catalogue)).toEqual([]);
    expect(setLaunchPickQuantity(picks, picks[0]!.key, 0)).toEqual([]);
  });

  test("saved simple identities survive before a menu read and after withdrawal without retaining price or authority", () => {
    const catalogue = hydrateMealDeckPublicMenu(snapshot());
    const picks = addLaunchPick(
      addLaunchPick([], "tavo-chicken", staticSku, {}),
      "tavo-chicken",
      sku,
      {},
      2,
      [],
      catalogue,
    );
    const encoded = encodeLaunchPicks(picks);
    const restored = decodeLaunchPicks(encoded);
    expect(restored).toEqual(picks);
    expect(encodeLaunchPicks(restored)).toBe(encoded);
    expect(encoded).not.toMatch(/price|name|publication|revision|foodInformation/);
    const withdrawn = snapshot();
    withdrawn.items.pop();
    const current = hydrateMealDeckPublicMenu(withdrawn);
    expect(findLaunchMenuItem("tavo-chicken", sku, current)).toBeUndefined();
    expect(launchMenuPickDisplayPrice(restored[1]!, current).itemsSubtotalPence).toBeNull();
    expect(updateLaunchPick(restored, restored[1]!.key, {}, 3, [], current)).toBe(restored);
    expect(setLaunchPickQuantity(restored, restored[1]!.key, 0)).toEqual([restored[0]!]);
  });

  test("mixed timed basket restoration preserves exact keys and individual expiry", () => {
    const catalogue = hydrateMealDeckPublicMenu(snapshot());
    const at = 100_000;
    const first = addLaunchPick([], "tavo-chicken", staticSku, {});
    const timed = updateTimedLaunchBasket(emptyTimedLaunchBasket(), first, at);
    const mixed = updateTimedLaunchBasket(
      timed,
      addLaunchPick(first, "tavo-chicken", sku, {}, 2, [], catalogue),
      at + 60_000,
    );
    const encoded = encodeTimedLaunchBasket(mixed);
    const restored = decodeTimedLaunchBasket(encoded, at + 60_001);
    expect(restored).toEqual(mixed);
    expect(encodeTimedLaunchBasket(restored)).toBe(encoded);
    const afterFirstExpires = expireTimedLaunchBasket(restored, at + LAUNCH_BASKET_TTL_MS);
    expect(afterFirstExpires.picks).toHaveLength(1);
    expect(afterFirstExpires.picks[0]!.itemId).toBe(sku);
    expect(
      expireTimedLaunchBasket(afterFirstExpires, at + LAUNCH_BASKET_TTL_MS + 60_000).picks,
    ).toEqual([]);
    const raw = JSON.parse(encodeLaunchPicks(mixed.picks)) as { picks: Record<string, unknown>[] };
    raw.picks[1]!["selections"] = { injected: [] };
    expect(decodeLaunchPicks(JSON.stringify({ version: 1, picks: raw.picks }))).toEqual(first);
  });

  test("simple products never become reviewed meal replacements just by sharing a section", () => {
    const live = snapshot();
    live.items[1]!.publication = {
      version: 1,
      kind: "simple",
      brandId: "loadd",
      sectionId: "loaded-fries",
      revision: 1,
    };
    const catalogue = hydrateMealDeckPublicMenu(live);
    const found = findLaunchMenuItem("loadd", sku, catalogue)!;
    expect(getLaunchCrossOffers(found.brand, found.item, {})).toEqual([]);
    const brand = getLaunchMenuBrand("skorch-burgers")!;
    const item = brand.sections.find((section) => section.id === "beef-smash-deck")!.items[0]!;
    const choices = getLaunchCrossOffers(brand, item, {
      "skorch-burgers-make-it-a-meal": ["skorch-burgers-make-it-a-meal-make-it-a-meal"],
    }).flatMap((offer) => offer.choices);
    expect(choices.some((choice) => choice.itemId === sku)).toBe(false);
    expect(launchMenuItemDescriptor(found.brand, found.section, found.item)).toBe(
      "Standalone product",
    );
    expect(
      findOtherBrandMenuMatches("spring onions", catalogue, "tavo-chicken").some(
        (match) => match.item.id === sku,
      ),
    ).toBe(false);
    expect(
      launchMenuItemDescriptor(
        { id: "tavo-chicken" },
        { id: "burgers", title: "Burgers" },
        { id: sku, description: "Fixture base product" },
      ),
    ).toBe("Standalone product");
  });

  test("simple favourites persist and stay removable while current availability remains unknown", () => {
    const favourites = toggleMenuFavourite([], "tavo-chicken", sku);
    expect(decodeMenuFavourites(encodeMenuFavourites(favourites))).toEqual(favourites);
    const known = resolveMenuFavourites(favourites, hydrateMealDeckPublicMenu(snapshot()));
    expect(favouriteCanBeOrdered(known[0]!.item, true)).toBe(true);
    const withdrawn = resolveMenuFavourites(favourites, launchMenuBrands);
    expect(withdrawn).toHaveLength(1);
    expect(withdrawn[0]!.item.name).toBe("Saved item unavailable");
    expect(favouriteCanBeOrdered(withdrawn[0]!.item, true)).toBe(false);
    expect(toggleMenuFavourite(favourites, "tavo-chicken", sku)).toEqual([]);
    expect(toggleMenuFavourite([], "unknown-brand", sku)).toEqual([]);
  });

  test("WhatsApp can guide and save a current simple product and refuses its withdrawal", () => {
    const menu = snapshot();
    const proposal: WhatsAppProposal = {
      intent: "add_item",
      brandId: "tavo-chicken",
      itemId: sku,
      quantity: 2,
      lineNumber: null,
      selections: [],
      crossSelections: [],
    };
    const context = { available: true, estimateMinutes: 20, guestEligible: true };
    const draft = {
      ...createWhatsAppDraft(),
      stage: "menu" as const,
      customer: { name: "Fixture customer", phone: "+447700900123" },
    };
    const review = advanceWhatsAppConversation(
      draft,
      { text: "Add fixture dessert", proposal },
      menu,
      context,
    );
    expect(review.draft.stage).toBe("item_review");
    const saved = advanceWhatsAppConversation(
      review.draft,
      { text: "", actionId: `mdw:${review.draft.revision}:save_item` },
      menu,
      context,
    );
    expect(saved.draft.picks).toHaveLength(1);
    expect(saved.draft.picks[0]).toMatchObject({ itemId: sku, quantity: 2, selections: {} });
    const withdrawn = snapshot();
    withdrawn.items.pop();
    expect(
      normaliseWhatsAppCatalogue(withdrawn)
        ?.brands.flatMap((brand) => brand.sections.flatMap((section) => section.items))
        .some((item) => item.id === sku),
    ).toBe(false);
    const rejected = advanceWhatsAppConversation(
      review.draft,
      { text: "", actionId: `mdw:${review.draft.revision}:save_item` },
      withdrawn,
      context,
    );
    expect(rejected.draft.picks).toEqual([]);
    expect(rejected.requestCheckout).not.toBe(true);
  });
});
