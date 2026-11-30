import type { LaunchMenuBrandId } from "./launch-menu-catalogue";

/** A reserved, server-issued identity. Retaining it locally grants no order authority. */
export const SIMPLE_PRODUCT_SKU_PATTERN =
  /^md-simple-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const SIMPLE_PRODUCT_PUBLICATION_LIMIT = 100;

/** Version-one publication deliberately reuses only these reviewed source sections. */
export const SIMPLE_PRODUCT_SECTIONS: Readonly<Record<LaunchMenuBrandId, readonly string[]>> = {
  "tavo-chicken": [
    "burgers",
    "fried-chicken-wings",
    "fried-chicken-tenders",
    "grilled-chicken-wings",
    "kids-meals",
    "sides",
    "cans-drinks",
    "desserts",
  ],
  moktl: ["mocktail-lounge", "desserts"],
  loadd: ["loaded-fries", "loaded-mac-cheese", "full-house", "sides", "cans-drinks", "desserts"],
  "skorch-burgers": ["beef-smash-deck", "kids-meal", "sides", "cans-drinks", "desserts"],
  souvano: ["stir-fry-donner", "heatwave", "lamb-chops", "desserts"],
};

export type SimpleProductPublication = {
  version: 1;
  kind: "simple";
  brandId: LaunchMenuBrandId;
  sectionId: string;
  revision: number;
};

export function isSimpleProductSku(value: unknown): value is string {
  return typeof value === "string" && SIMPLE_PRODUCT_SKU_PATTERN.test(value);
}

export function isSimpleProductBrand(value: unknown): value is LaunchMenuBrandId {
  return typeof value === "string" && Object.hasOwn(SIMPLE_PRODUCT_SECTIONS, value);
}

export function isApprovedSimpleProductSection(brandId: unknown, sectionId: unknown): boolean {
  return (
    isSimpleProductBrand(brandId) &&
    typeof sectionId === "string" &&
    SIMPLE_PRODUCT_SECTIONS[brandId].includes(sectionId)
  );
}

/** Browser/native-safe parsing; extra fields never become publication or pricing authority. */
export function parseSimpleProductPublication(value: unknown): SimpleProductPublication | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const keys = Object.keys(row).sort();
  if (
    keys.join(",") !== "brandId,kind,revision,sectionId,version" ||
    row["version"] !== 1 ||
    row["kind"] !== "simple" ||
    !isSimpleProductBrand(row["brandId"]) ||
    !isApprovedSimpleProductSection(row["brandId"], row["sectionId"]) ||
    !Number.isSafeInteger(row["revision"]) ||
    (row["revision"] as number) < 1
  )
    return null;
  return {
    version: 1,
    kind: "simple",
    brandId: row["brandId"],
    sectionId: row["sectionId"] as string,
    revision: row["revision"] as number,
  };
}
