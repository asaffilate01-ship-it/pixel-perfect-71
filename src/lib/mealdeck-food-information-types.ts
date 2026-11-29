/** Shared web/terminal contract. Keep this module free of web runtime dependencies. */

/** FSA allergen groups, not an automatic ingredient or suitability assessment. */
export const FOOD_ALLERGENS = [
  { id: "celery", label: "Celery" },
  { id: "gluten_cereals", label: "Cereals containing gluten" },
  { id: "crustaceans", label: "Crustaceans" },
  { id: "eggs", label: "Eggs" },
  { id: "fish", label: "Fish" },
  { id: "lupin", label: "Lupin" },
  { id: "milk", label: "Milk" },
  { id: "molluscs", label: "Molluscs" },
  { id: "mustard", label: "Mustard" },
  { id: "peanuts", label: "Peanuts" },
  { id: "sesame", label: "Sesame" },
  { id: "soya", label: "Soya" },
  { id: "sulphites", label: "Sulphur dioxide and sulphites" },
  { id: "tree_nuts", label: "Tree nuts" },
] as const;

export type FoodAllergen = (typeof FOOD_ALLERGENS)[number]["id"];

/** Public fields only. Validate server data before treating it as this type. */
export type PublicFoodInformation =
  | { status: "unreviewed" }
  | {
      status: "reviewed";
      serving: string;
      ingredients: string;
      contains: FoodAllergen[];
      mayContain: FoodAllergen[];
      crossContact: string;
      reviewedAt: string;
    };
