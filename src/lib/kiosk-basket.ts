import { addLaunchPick, decodeLaunchPicks, encodeLaunchPicks, findLaunchMenuItem, type LaunchMenuPick } from "./launch-menu-picks";
import type { LaunchMenuBrand } from "./launch-menu-catalogue";
import { launchMenuOfferBasketDisplayPrice } from "./launch-menu-display-prices";
import { readKioskCode, type Destination } from "./kiosk-code";

// Round-trip the full basket. Never silently lose a modifier or substitute a stale product.
export function rebuildKioskBasket(raw: string | null, catalogue: LaunchMenuBrand[]) {
  if (!raw) return null;
  const decoded = decodeLaunchPicks(raw);
  if (!decoded.length || encodeLaunchPicks(decoded) !== raw) return null;
  let fresh: LaunchMenuPick[] = [];
  for (const p of decoded) {
    if (findLaunchMenuItem(p.brandId, p.itemId, catalogue)?.item.available !== true) return null;
    fresh = addLaunchPick(fresh, p.brandId, p.itemId, p.selections, p.quantity, p.crossSelections ?? [], catalogue);
  }
  return encodeLaunchPicks(fresh) === raw &&
    launchMenuOfferBasketDisplayPrice(fresh, catalogue).itemsSubtotalPence !== null ? fresh : null;
}

export function importKioskBasket(code: string, destination: Destination, catalogue: LaunchMenuBrand[]) {
  return rebuildKioskBasket(readKioskCode(code, destination, Date.now()), catalogue);
}
