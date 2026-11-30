import { launchMenuBrands, type LaunchMenuBrand } from "../../../src/lib/launch-menu-catalogue";

/**
 * A v2 response fixture for a kitchen with no currently available source rows.
 * Keep native contract tests independent of the web app's hydration/dependencies.
 * Source identities are shared; availability and prices below are explicit API data.
 */
export function unavailableCatalogueBrands(): LaunchMenuBrand[] {
  return launchMenuBrands.map((brand) => ({
    ...brand,
    optionGroups: brand.optionGroups.map((group) => ({
      ...group,
      options: group.options.map((option) => ({
        ...option,
        available: false,
        unavailableReason: "Currently unavailable",
      })),
    })),
    sections: brand.sections.map((section) => ({
      ...section,
      items: section.items.map((item) => ({
        ...item,
        available: false,
        pricePence: null,
        replacementPricePence: null,
        availableOptionIds: [],
        foodInformation: { status: "unreviewed" },
        ...(item.priceVariants
          ? {
              priceVariants: item.priceVariants.map((variant) => ({
                ...variant,
                available: false,
              })),
            }
          : {}),
      })),
    })),
  }));
}
