import type { LaunchMenuBrand } from "./launch-menu-catalogue";
import {
  addLaunchPick,
  canQuickAddLaunchItem,
  launchPickCount,
  MAX_LAUNCH_PICKS,
  type LaunchMenuPick,
} from "./launch-menu-picks";
export type Merchandising = {
  enabled: boolean;
  crossBrand: boolean;
  checkout: boolean;
  hidden: string[];
  links: [string, string][];
  limit: number;
};
export const defaults: Merchandising = {
  enabled: true,
  crossBrand: true,
  checkout: true,
  hidden: [],
  links: [],
  limit: 3,
};
export type Insights = {
  rules: Merchandising;
  pairs: [string, string, number][];
  popular: string[];
};
export const baseline: Insights = { rules: defaults, pairs: [], popular: [] };
function family(label: string): keyof typeof reasons {
  if (/milk.?cake|dessert|brownie|cookie|ice cream/i.test(label))
    return "dessert";
  if (
    /drink|water|coke|pepsi|tango|mocktail|milkshake|lemonade|moktl/i.test(
      label,
    )
  )
    return "drink";
  if (/sauce|dip|mayo|ketchup/i.test(label)) return "dip";
  if (/fries|side|rice|naan|bites|wedges|onion rings|slaw/i.test(label))
    return "side";
  return "main";
}
const reasons = {
  drink: "Something to sip",
  side: "Add a side",
  dip: "A dip for your meal",
  dessert: "A sweet finish",
  main: "Something savoury",
};
export function suggestions(
  catalogue: LaunchMenuBrand[],
  picks: LaunchMenuPick[],
  gap: number,
  insights = baseline,
  recent: string[] = [],
  checkout = false,
  previousIds: string[] = [],
  mode: "quick" | "visual" | "topup" = "quick",
) {
  const { rules, pairs, popular } = insights;
  if (
    !picks.length ||
    launchPickCount(picks) >= MAX_LAUNCH_PICKS ||
    !rules.enabled ||
    (checkout && !rules.checkout)
  )
    return [];
  const brands = new Set(picks.map((p) => p.brandId));
  const chosen = new Set(
    picks.flatMap((p) => [
      p.itemId,
      ...(p.crossSelections ?? []).map((c) => c.itemId),
    ]),
  );
  const all = catalogue.flatMap((brand) =>
    brand.sections.flatMap((section) =>
      section.items.map((item) => ({
        brand,
        section,
        item,
        kind: family(section.id + " " + item.name + " " + brand.id),
      })),
    ),
  );
  const present = new Set(
    all.filter((e) => chosen.has(e.item.id)).map((e) => e.kind),
  );
  for (const pick of picks) {
    for (const child of pick.crossSelections ?? []) present.add(child.slot);
    for (const ids of Object.values(pick.selections))
      for (const id of ids) if (family(id) !== "main") present.add(family(id));
  }
  const blocked = new Set(rules.hidden);
  const names = new Set(
    all
      .filter((e) => chosen.has(e.item.id))
      .map((e) => e.item.name.trim().toLowerCase()),
  );
  const ranked = all
    .flatMap((e) => {
      const { item, brand, kind } = e;
      const id = item.id,
        price = item.priceVariants?.length
          ? Math.min(
              ...item.priceVariants
                .filter((v) => v.available !== false)
                .map((v) => v.pricePence),
            )
          : (item.pricePence ?? 0),
        cross = !brands.has(brand.id);
      if (
        !Number.isSafeInteger(price) ||
        price < 1 ||
        blocked.has(id) ||
        chosen.has(id) ||
        names.has(item.name.trim().toLowerCase()) ||
        (cross && !rules.crossBrand) ||
        item.available !== true ||
        (!canQuickAddLaunchItem(item) && mode !== "visual") ||
        (!canQuickAddLaunchItem(item) &&
          item.optionGroupIds.some((groupId) => {
            const group = brand.optionGroups.find((g) => g.id === groupId);
            return (
              !group ||
              (group.required &&
                !group.when &&
                !group.options.some(
                  (o) =>
                    o.available !== false &&
                    (!item.availableOptionIds ||
                      item.availableOptionIds.includes(o.id)),
                ))
            );
          })) ||
        item.promotion
      )
        return [];
      const link = rules.links.some(([a, b]) => chosen.has(a) && b === id);
      const affinity = Math.max(
        0,
        ...pairs
          .filter(([a, b]) => chosen.has(a) && b === id)
          .map((pair) => pair[2]),
      );
      const repeat =
        previousIds.includes(id) ||
        (recent.includes(item.name) &&
          all.filter((row) => row.item.name === item.name).length === 1);
      if (
        !link &&
        !affinity &&
        !repeat &&
        (present.has(kind) ||
          (mode !== "visual" && kind === "main" && present.has("side")))
      )
        return [];
      const helpful = gap > 0 && price >= gap && price - gap <= 300;
      const score =
        (link ? 100 : 0) +
        affinity * 50 +
        (repeat ? 18 : 0) +
        (helpful ? 25 - (price - gap) / 20 : 0) +
        (popular.includes(id) ? 7 : 0) +
        (cross ? 5 : 0) +
        (kind === "dip" && !present.has("side") ? -6 : 0);
      const why = link
        ? "Kitchen pick"
        : affinity
          ? "Frequently bought together"
          : repeat
            ? "Ordered before"
            : helpful
              ? "Towards free delivery"
              : reasons[kind];
      return [
        {
          ...e,
          score,
          why,
          cross,
          price,
          custom: !canQuickAddLaunchItem(item),
          local: popular.includes(id),
        },
      ];
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.price - b.price ||
        a.item.id.localeCompare(b.item.id),
    );
  if (mode === "topup") {
    if (gap <= 0) return [];
    let best: typeof ranked = [];
    let cost = Infinity;
    const allowPair =
      rules.limit >= 2 && MAX_LAUNCH_PICKS - launchPickCount(picks) >= 2;
    for (const a of ranked) {
      if (
        a.price >= gap &&
        a.price <= cost &&
        (a.price < cost || best.length === 2)
      ) {
        best = [a];
        cost = a.price;
      }
      if (!allowPair || a.price >= gap) continue;
      for (const b of ranked) {
        const sum = a.price + b.price;
        if (
          a.kind !== b.kind &&
          a.item.name.trim().toLowerCase() !==
            b.item.name.trim().toLowerCase() &&
          sum >= gap &&
          sum < cost
        ) {
          best = [a, b];
          cost = sum;
        }
      }
    }
    return rules.limit > 0 && cost - gap <= 300 ? best : [];
  }
  const groups = new Set<string>();
  return ranked
    .filter((e) => {
      const name = e.item.name.trim().toLowerCase();
      if (groups.has(e.kind) || names.has(name)) return false;
      groups.add(e.kind);
      names.add(name);
      return true;
    })
    .slice(
      0,
      Math.min(
        MAX_LAUNCH_PICKS - launchPickCount(picks),
        checkout ? Math.min(2, rules.limit) : rules.limit,
      ),
    );
}
export function restorableSlot(
  slot: string,
  available: string[],
  now = Date.now(),
) {
  return Date.parse(slot) > now && available.includes(slot);
}

export function addSuggestions(
  catalogue: LaunchMenuBrand[],
  picks: LaunchMenuPick[],
  entries: ReturnType<typeof suggestions>,
) {
  let next = picks;
  for (const { brand, item, price } of entries) {
    const live = catalogue
      .find((b) => b.id === brand.id)
      ?.sections.flatMap((s) => s.items)
      .find((x) => x.id === item.id);
    if (
      !live ||
      live.available !== true ||
      live.promotion ||
      live.pricePence !== price ||
      !canQuickAddLaunchItem(live) ||
      next.some((p) => p.itemId === item.id)
    )
      return picks;
    const updated = addLaunchPick(
      next,
      brand.id,
      item.id,
      {},
      1,
      [],
      catalogue,
    );
    if (updated.length !== next.length + 1) return picks;
    next = updated;
  }
  return next;
}

// Tab-local only. Keep analytics separate from the priced order payload.
export function suggestedIds(picks: LaunchMenuPick[]) {
  try {
    const saved = JSON.parse(sessionStorage.getItem("md-suggested") ?? "null");
    if (saved?.until > Date.now() && Array.isArray(saved.ids))
      return {
        basketSuggestions: picks
          .filter((p) => saved.ids.includes(p.itemId))
          .map((p) => p.itemId)
          .slice(0, 20),
      };
  } catch {
    /* No attribution with storage disabled. */
  }
  return {};
}
