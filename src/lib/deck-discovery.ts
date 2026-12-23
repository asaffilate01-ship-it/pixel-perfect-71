import type { LaunchMenuBrand, LaunchMenuItem } from "./launch-menu-catalogue";
import type { LaunchMenuPick } from "./launch-menu-picks";
const titles: Record<string, string> = {
  "skorch-burgers-beef-smash-deck-the-ace": "The Ace – Single Smash Burger",
  "skorch-burgers-beef-smash-deck-double-deal":
    "Double Deal – Double Smash Burger",
  "loadd-loaded-fries-jack-of-diamonds": "Chicken Shawarma Loaded Fries",
  "loadd-loaded-fries-king-of-spades": "Smash Beef Loaded Fries",
  "loadd-full-house-king-of-hearts": "Fried Chicken Loaded Fries & Mac Box",
};
export function dishTitle(item: LaunchMenuItem) {
  return (
    (!item.publication && Object.hasOwn(titles, item.id) && titles[item.id]) ||
    item.name
  );
}
export const shelves = [
  "Meal deals & offers",
  "Most popular",
  "Meals under £10",
  "Meals for two",
  "Family bundles",
  "Mix & match",
  "Brand menus",
  "Sides, sauces, drinks & desserts",
] as const;
export function discoveries(
  catalogue: LaunchMenuBrand[],
  picks: LaunchMenuPick[],
  shelf: number,
  popular: string[] = [],
  recent: string[] = [],
) {
  const chosen = new Set(picks.map((p) => p.itemId));
  const brands = new Set(picks.map((p) => p.brandId));
  const all = catalogue.flatMap((brand) =>
    brand.sections.flatMap((section) =>
      section.items
        .filter(
          (item) =>
            item.available === true &&
            Number.isSafeInteger(item.pricePence) &&
            item.pricePence! >= 0,
        )
        .map((item) => ({ brand, section, item })),
    ),
  );
  const filtered = all.filter(({ brand, section, item }) => {
    const extra =
      brand.id === "moktl" ||
      /sides|drinks|sauces|dessert|milkcake/i.test(section.id);
    const meal = /meal|munch-box|bundle|full-house/i.test(
      section.id + " " + item.name,
    );
    switch (shelf) {
      case 0:
        return (
          Boolean(item.promotion) ||
          meal ||
          item.optionGroupIds.some((g) => g.includes("make-it-a-meal"))
        );
      case 1:
        return popular.includes(item.id);
      case 2:
        return !extra && meal && item.pricePence! < 1000;
      case 3:
      case 4:
        return !extra;
      case 5:
        return !chosen.has(item.id);
      case 7:
        return extra;
      default:
        return false;
    }
  });
  if (shelf === 1)
    return filtered.sort(
      (a, b) => popular.indexOf(a.item.id) - popular.indexOf(b.item.id),
    );
  if (shelf === 5 && (chosen.size || recent.length)) {
    const previous = new Set(recent);
    const familiar = new Set(
      all
        .filter(
          (e) =>
            previous.has(e.item.name) &&
            all.filter((other) => other.item.name === e.item.name).length === 1,
        )
        .map((e) => e.brand.id),
    );
    const extra = (e: (typeof all)[number]) =>
      e.brand.id === "moktl" ||
      /sides|drinks|sauces|dessert|milkcake/i.test(e.section.id);
    const basket = all.filter((e) => chosen.has(e.item.id));
    const hasMain = basket.some((e) => !extra(e));
    const hasExtra = basket.some(extra);
    const score = (e: (typeof all)[number]) =>
      (brands.has(e.brand.id) ? 0 : 16) +
      ((hasMain && !hasExtra && extra(e)) || (hasExtra && !hasMain && !extra(e))
        ? 8
        : 0) +
      (familiar.has(e.brand.id) ? 4 : 0) +
      (popular.includes(e.item.id) ? 2 : 0);
    return filtered.sort((a, b) => score(b) - score(a));
  }
  return filtered;
}
export function repeatMatches(names: string[], catalogue: LaunchMenuBrand[]) {
  const all = discoveries(catalogue, [], 5);
  return names.map((name) => {
    const matches = all.filter(({ item }) => item.name === name);
    return matches.length === 1 ? matches[0] : null;
  });
}
