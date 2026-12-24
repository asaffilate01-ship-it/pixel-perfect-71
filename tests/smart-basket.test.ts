import { describe, test, expect } from "bun:test";
import { launchMenuBrands } from "../src/lib/launch-menu-catalogue";
import { addLaunchPick } from "../src/lib/launch-menu-picks";
import {
  suggestions,
  restorableSlot,
  baseline,
  addSuggestions,
  defaults,
} from "../src/lib/smart-basket";
import {
  updateTimedLaunchBasket,
  emptyTimedLaunchBasket,
  expireTimedLaunchBasket,
  LAUNCH_BASKET_TTL_MS,
} from "../src/lib/launch-basket-expiration";
import { normaliseCheckoutSelection } from "../src/lib/mealdeck-checkout-selection";
const menu = structuredClone(launchMenuBrands);
for (const b of menu)
  for (const s of b.sections) for (const i of s.items) i.available = true;
const first = menu
  .find((b) => b.id === "loadd")!
  .sections.find((s) => s.id === "loaded-mac-cheese")!.items[0]!;
const picks = addLaunchPick([], "loadd", first.id, {}, 1, [], menu);
describe("MealDeck smart basket", () => {
  test("cross-brand bundle is explicit, reversible and accepted by the checkout validator", () => {
    const rows = suggestions(menu, picks, 0);
    expect(rows.some((r) => r.cross)).toBe(true);
    const next = addSuggestions(menu, picks, rows.slice(0, 2));
    expect(next).toHaveLength(3);
    expect(picks).toHaveLength(1);
    expect(
      suggestions(menu, next, 0).some((r) =>
        next.some((p) => p.itemId === r.item.id),
      ),
    ).toBe(false);
    const quote = normaliseCheckoutSelection(
      {
        action: "quote",
        fulfilment: "pickup",
        packing: {
          cutleryRequested: false,
          separateBags: false,
          bagCount: 1,
          allocations: [],
        },
        picks: next.map(({ brandId, itemId, quantity, selections }) => ({
          brandId,
          itemId,
          quantity,
          selections,
        })),
      },
      "11111111-1111-4111-8111-111111111111",
    );
    expect(quote.lines.map((x) => x.sku)).toEqual(next.map((x) => x.itemId));
  });
  test("a changed price, stock or required choice cancels the entire pair", () => {
    const rows = suggestions(menu, picks, 0).slice(0, 2);
    for (const change of [
      { available: false },
      { pricePence: null },
      { pricePence: 99999 },
      { optionGroupIds: ["size"] },
    ]) {
      const changed = structuredClone(menu);
      Object.assign(
        changed
          .flatMap((b) => b.sections)
          .flatMap((s) => s.items)
          .find((i) => i.id === rows[1]!.item.id)!,
        change,
      );
      expect(addSuggestions(changed, picks, rows)).toBe(picks);
    }
  });
  test("staff exclusions, location preferences and checkout switch take precedence", () => {
    const rules = { ...defaults, crossBrand: false, checkout: false };
    expect(
      suggestions(menu, picks, 0, { ...baseline, rules }).some((r) => r.cross),
    ).toBe(false);
    expect(
      suggestions(menu, picks, 0, { ...baseline, rules }, [], true),
    ).toEqual([]);
    const id = suggestions(menu, picks, 0)[0]!.item.id;
    expect(
      suggestions(menu, picks, 0, {
        ...baseline,
        rules: { ...defaults, hidden: [id] },
      }).some((e) => e.item.id === id),
    ).toBe(false);
  });
  test("paid order affinity and recent purchases reorder suggestions", () => {
    const id = suggestions(menu, picks, 0).at(-1)!.item.id;
    expect(
      suggestions(menu, picks, 0, {
        ...baseline,
        pairs: [[first.id, id, 0.9]],
      })[0]?.why,
    ).toBe("Frequently bought together");
    expect(
      suggestions(menu, picks, 0, baseline, ["Virgin Mojito"])[0]?.item.name,
    ).toBe("Virgin Mojito");
  });
  test("adding extras never renews the original basket expiry", () => {
    const now = Date.now();
    const timed = updateTimedLaunchBasket(emptyTimedLaunchBasket(), picks, now);
    const next = addSuggestions(
      menu,
      picks,
      suggestions(menu, picks, 0).slice(0, 1),
    );
    const changed = updateTimedLaunchBasket(timed, next, now + 60000);
    expect(
      expireTimedLaunchBasket(changed, now + LAUNCH_BASKET_TTL_MS).picks,
    ).toEqual(next.slice(1));
  });
});
test("opt-in member product IDs never override exclusions or availability", () => {
  const id = suggestions(menu, picks, 0).at(-1)!.item.id;
  expect(suggestions(menu, picks, 0, baseline, [], true, [id])[0]?.why).toBe(
    "Ordered before",
  );
  expect(
    suggestions(
      menu,
      picks,
      0,
      { ...baseline, rules: { ...defaults, hidden: [id] } },
      [],
      true,
      [id],
    ).some((row) => row.item.id === id),
  ).toBe(false);
});
test("delivery gap, manual pairing and quantity caps", () => {
  const rows = suggestions(menu, picks, 100);
  expect(rows[0]?.price).toBe(100);
  const target = rows.at(-1)!.item.id;
  expect(
    suggestions(menu, picks, 100, {
      ...baseline,
      rules: { ...defaults, links: [[first.id, target]] },
    })[0]?.item.id,
  ).toBe(target);
  expect(suggestions(menu, [], 0)).toEqual([]);
});

test("restore only a still offered future time", () => {
  const time = "2026-12-23T22:30:00.000Z";
  const now = Date.parse(time) - 3600000;
  expect(restorableSlot(time, [time], now)).toBe(true);
  expect(restorableSlot(time, [], now)).toBe(false);
  expect(restorableSlot(time, [time], now + 3600000)).toBe(false);
  expect(restorableSlot("bad", ["bad"], now)).toBe(false);
});

test("a configured main can follow fries but cannot bypass the customiser", () => {
  const brand = menu.find((b) => b.id === "skorch-burgers")!;
  const items = brand.sections.flatMap((s) => s.items);
  const fries = items.find((i) => i.name === "Fries")!;
  const burger = items.find((i) =>
    i.optionGroupIds.some((g) => g.endsWith("make-it-a-meal")),
  )!;
  const basket = addLaunchPick([], brand.id, fries.id, {}, 1, [], menu);
  const info = {
    ...baseline,
    rules: { ...defaults, links: [[fries.id, burger.id] as [string, string]] },
    popular: [burger.id],
  };
  const rows = suggestions(menu, basket, 0, info, [], true, [], "visual");
  expect(rows[0]?.item.id).toBe(burger.id);
  expect(rows[0]?.custom).toBe(true);
  expect(rows[0]?.local).toBe(true);
  expect(addSuggestions(menu, basket, [rows[0]!])).toBe(basket);
  expect(
    suggestions(menu, basket, 0, baseline, [], true, [], "visual").some(
      (x) => x.local,
    ),
  ).toBe(false);
});
test("delivery chooses a closer pair than a more expensive single and respects limits", () => {
  const copy = structuredClone(menu);
  const candidates = suggestions(copy, picks, 0);
  const keep = candidates.map((r) => r.item.id);
  for (const b of copy)
    for (const s of b.sections)
      for (const item of s.items) {
        const index = keep.indexOf(item.id);
        if (index >= 0) item.pricePence = [100, 150, 299][index]!;
        else if (item.id !== first.id) item.available = false;
      }
  const best = suggestions(copy, picks, 250, baseline, [], false, [], "topup");
  expect(best.map((r) => r.price).sort()).toEqual([100, 150]);
  expect(addSuggestions(copy, picks, best)).toHaveLength(3);
  expect(
    suggestions(
      copy,
      picks,
      250,
      { ...baseline, rules: { ...defaults, limit: 1 } },
      [],
      false,
      [],
      "topup",
    ).length,
  ).toBeLessThan(2);
  expect(suggestions(copy, picks, 0, baseline, [], true, [], "topup")).toEqual(
    [],
  );
  expect(
    suggestions(copy, picks, 999, baseline, [], false, [], "topup"),
  ).toEqual([]);
});

import { deliveryClosureLabel } from "../src/lib/trading-clock";
test("delivery cutoff explains the actual UK hour without assuming a kitchen hold", () => {
  expect(deliveryClosureLabel("2026-12-23T22:14:59Z")).toBe("");
  expect(deliveryClosureLabel("2026-12-23T22:15:00Z")).toBe(
    "Delivery closed at 10:15 pm",
  );
  expect(deliveryClosureLabel("2026-07-01T21:15:00Z")).toBe(
    "Delivery closed at 10:15 pm",
  );
  expect(deliveryClosureLabel("2026-12-23T12:00:00Z")).toBe(
    "Kitchen opens at 5pm",
  );
  expect(deliveryClosureLabel("2027-01-04T17:00:00Z")).toBe("Closed today");
  expect(deliveryClosureLabel(null)).toBe("");
});

import { mealSaving } from "../src/lib/smart-basket";
const skorch = menu.find((b) => b.id === "skorch-burgers")!;
const burger = skorch.sections[0]!.items[0]!;
const coke = skorch.sections
  .flatMap((s) => s.items)
  .find((i) => i.name === "Coke")!;
test("meal deal savings require available equivalent sides and included drinks", () => {
  expect(mealSaving(skorch, burger.id, 250, [])?.saving).toBe(50);
  expect(mealSaving(skorch, burger.id, 300, [])).toBeNull();
  const copy = structuredClone(skorch);
  copy.sections[0]!.items[0]!.availableOptionIds = [];
  expect(mealSaving(copy, burger.id, 250, [])).toBeNull();
  expect(
    mealSaving(skorch, burger.id, 250, [
      skorch.sections.flatMap((s) => s.items).find((i) => i.name === "Fries")!
        .id,
    ]),
  ).toBeNull();
});
test("group quantities keep drinks relevant until each main is covered", () => {
  const four = [{ ...picks[0]!, quantity: 4 }];
  const group = addLaunchPick(four, skorch.id, coke.id, {}, 1, [], menu);
  expect(suggestions(menu, group, 0).find((r) => r.kind === "drink")?.why).toBe(
    "4 mains · 1 drink",
  );
  const full = addLaunchPick(group, skorch.id, coke.id, {}, 3, [], menu);
  expect(suggestions(menu, full, 0).some((r) => r.kind === "drink")).toBe(
    false,
  );
});
test("meal inclusions beat purchase history, cross-brand links and popularity", () => {
  const meal = {
    ...picks[0]!,
    brandId: skorch.id,
    itemId: burger.id,
    selections: {
      "skorch-burgers-make-it-a-meal": [
        "skorch-burgers-make-it-a-meal-make-it-a-meal",
      ],
    },
  };
  const rows = suggestions(
    menu,
    [meal],
    0,
    {
      ...baseline,
      popular: [coke.id],
      rules: { ...defaults, links: [[burger.id, coke.id]] },
    },
    [],
    true,
    [coke.id],
    "visual",
  );
  expect(rows.some((r) => r.kind === "side" || r.kind === "drink")).toBe(false);
  expect(rows.some((r) => r.kind === "dessert")).toBe(true);
});
test("skips suppress duplicate names across brands, including delivery top-ups", () => {
  for (const mode of ["visual", "topup"] as const) {
    const rows = suggestions(
      menu,
      picks,
      100,
      baseline,
      [],
      true,
      [coke.id],
      mode,
      { skipped: [" coke "] },
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.item.name === "Coke")).toBe(false);
  }
});
test("London meal time supports BST and GMT, including scheduled orders", () => {
  const rank = (date: string) =>
    suggestions(menu, picks, 0, baseline, [], true, [], "visual", {
      at: Date.parse(date),
    })[0]?.kind;
  expect(rank("2026-07-01T18:59:00Z")).toBe("side");
  expect(rank("2026-07-01T19:00:00Z")).toBe("dessert");
  expect(rank("2026-12-01T19:00:00Z")).toBe("side");
});
test("accepted suggestions gently favour matching brands without overriding hidden items", () => {
  const rows = suggestions(menu, picks, 0, baseline, [], false, [], "visual", {
    accepted: ["moktl"],
  });
  expect(rows.find((r) => r.kind === "drink")?.brand.id).toBe("moktl");
  const id = rows.find((r) => r.kind === "drink")!.item.id;
  expect(
    suggestions(
      menu,
      picks,
      0,
      { ...baseline, rules: { ...defaults, hidden: [id] } },
      [],
      false,
      [],
      "visual",
      { accepted: ["moktl"] },
    ).some((r) => r.item.id === id),
  ).toBe(false);
});

import { nextKitchenOpening } from "../src/lib/trading-clock";
test("closed checkout offers opening information, never an invented slot", () => {
  expect(nextKitchenOpening("2026-12-23T22:59:59Z")).toBe("");
  expect(nextKitchenOpening("2026-12-23T23:00:00Z")).toBe(
    "Kitchen opens tomorrow (Thursday) at 5pm UK time.",
  );
  expect(nextKitchenOpening("2026-12-24T00:00:00Z")).toBe(
    "Kitchen opens today at 5pm UK time.",
  );
  expect(nextKitchenOpening("2026-12-27T23:30:00Z")).toContain(
    "tomorrow (Monday)",
  );
  expect(nextKitchenOpening("2027-01-03T23:30:00Z")).toContain("on Tuesday");
  expect(nextKitchenOpening("2027-03-27T23:45:00Z")).toContain(
    "tomorrow (Sunday) at 4pm",
  );
  expect(nextKitchenOpening("2026-07-01T22:00:00Z")).toContain(
    "tomorrow (Thursday)",
  );
  expect(nextKitchenOpening(null)).toBe("");
});
