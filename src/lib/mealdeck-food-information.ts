import { z } from "zod";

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
const allergenIds = FOOD_ALLERGENS.map((entry) => entry.id) as [FoodAllergen, ...FoodAllergen[]];
const unsafeText = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
// Permit ordinary multiline text while rejecting hidden control/directional text.
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) =>
      [...value].every(
        (character) =>
          character === "\t" ||
          character === "\n" ||
          character === "\r" ||
          !unsafeText.test(character),
      ),
    );
const allergens = z
  .array(z.enum(allergenIds))
  .max(14)
  .refine((values) => new Set(values).size === values.length);
const date = z
  .string()
  .max(64)
  .refine((value) => /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)));

export const foodDocumentSchema = z
  .object({
    serving: text(160),
    ingredients: text(3000),
    contains: allergens,
    mayContain: allergens,
    crossContact: text(1200),
    evidence: text(1500),
  })
  .strict()
  .refine((value) => !value.contains.some((entry) => value.mayContain.includes(entry)), {
    message: "Use Contains or May contain for each allergen, not both.",
  });
export type FoodInformationDocument = z.infer<typeof foodDocumentSchema>;
export const emptyFoodDocument = (): FoodInformationDocument => ({
  serving: "",
  ingredients: "",
  contains: [],
  mayContain: [],
  crossContact: "",
  evidence: "",
});

export const opsFoodInformationSchema = z
  .object({
    itemId: z.uuid(),
    itemName: z.string().min(1).max(140),
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    basis: z.string().regex(/^[a-f0-9]{32}$/),
    status: z.enum(["unreviewed", "reviewed", "needs_review"]),
    document: foodDocumentSchema,
    reviewedAt: date.nullable(),
    updatedAt: date.nullable(),
  })
  .strict()
  .refine((value) =>
    value.status === "unreviewed" ? value.reviewedAt === null : value.reviewedAt !== null,
  );
export type OpsFoodInformation = z.infer<typeof opsFoodInformationSchema>;

/** Customer boundary deliberately omits staff identity, evidence and recipe costs. */
export const publicFoodInformationSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unreviewed") }),
  z
    .object({
      status: z.literal("reviewed"),
      serving: text(160),
      ingredients: text(3000).refine((value) => !!value.trim()),
      contains: allergens,
      mayContain: allergens,
      crossContact: text(1200).refine((value) => !!value.trim()),
      reviewedAt: date,
    })
    .refine((value) => !value.contains.some((entry) => value.mayContain.includes(entry))),
]);
export type PublicFoodInformation = z.infer<typeof publicFoodInformationSchema>;

export function parsePublicFoodInformation(value: unknown): PublicFoodInformation {
  const parsed = publicFoodInformationSchema.safeParse(value);
  return parsed.success ? parsed.data : { status: "unreviewed" };
}

export function validateFoodInformationDraft(
  document: FoodInformationDocument,
  reviewed: boolean,
): string | null {
  if (!foodDocumentSchema.safeParse(document).success)
    return "Check the field lengths and allergen selections. An allergen cannot be in both lists.";
  if (
    reviewed &&
    (!document.ingredients.trim() ||
      !document.crossContact.trim() ||
      document.evidence.trim().length < 10)
  )
    return "Add the ingredient information, cross-contact assessment and a supplier or recipe evidence reference before publishing.";
  return null;
}

export function foodAllergenLabels(values: readonly FoodAllergen[]) {
  return values
    .map((value) => FOOD_ALLERGENS.find((entry) => entry.id === value)!.label)
    .join(", ");
}
