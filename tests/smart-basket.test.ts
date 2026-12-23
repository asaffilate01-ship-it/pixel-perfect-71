import { describe, test, expect } from "bun:test";
import { launchMenuBrands } from "../src/lib/launch-menu-catalogue";
import { addLaunchPick } from "../src/lib/launch-menu-picks";
import {
  suggestions,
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
