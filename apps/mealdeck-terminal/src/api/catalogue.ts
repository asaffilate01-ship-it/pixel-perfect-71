import { z } from "zod";
import {
  LAUNCH_MENU_PRICE_REVISION,
  findLaunchMenuItem,
  isSimpleProductSku,
  parseSimpleProductPublication,
  isMealDeckMilkcakePromotion,
  FOOD_ALLERGENS,
  type LaunchMenuBrand,
  type SimpleProductPublication,
  type MealDeckMilkcakePromotion,
} from "../menu";

const brandId = z.enum(["skorch-burgers", "tavo-chicken", "loadd", "moktl", "souvano"]);
const refs = z.array(z.string());
const description = z.string().optional();
const publication = z.unknown().transform((value, context): SimpleProductPublication => {
  const parsed = parseSimpleProductPublication(value);
  if (parsed) return parsed;
  context.addIssue({ code: "custom", message: "Invalid simple-product publication." });
  return z.NEVER;
});
const promotion = z.custom<MealDeckMilkcakePromotion>(isMealDeckMilkcakePromotion);
const foodAllergen = z.enum(FOOD_ALLERGENS.map((value) => value.id));
const foodInformation = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unreviewed") }).strict(),
  z
    .object({
      status: z.literal("reviewed"),
      serving: z.string().max(160),
      ingredients: z.string().min(1).max(3000),
      contains: z.array(foodAllergen).max(14),
      mayContain: z.array(foodAllergen).max(14),
      crossContact: z.string().min(1).max(1200),
      reviewedAt: z.string().datetime({ offset: true }),
    })
    .strict(),
]);
const brand = z
  .object({
    id: brandId,
    name: z.string(),
    accent: z.string(),
    description,
    sourceRefs: refs,
    sections: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        description,
        sourceRefs: refs,
        items: z.array(
          z.object({
            id: z.string(),
            publication: publication.optional(),
            name: z.string(),
            description,
            pricePence: z.number().int().nonnegative().nullable(),
            available: z.boolean(),
            availableOptionIds: refs,
            replacementPricePence: z.number().int().nonnegative().nullable(),
            replacementLabel: z.string().optional(),
            promotion: promotion.optional(),
            foodInformation: foodInformation.optional(),
            optionGroupIds: refs,
            sourceRefs: refs,
            priceVariants: z
              .array(
                z.object({
                  groupId: z.string(),
                  optionId: z.string(),
                  label: z.string(),
                  selections: z.record(z.string(), z.string()),
                  pricePence: z.number().int().nonnegative(),
                  available: z.boolean(),
                }),
              )
              .optional(),
          }),
        ),
      }),
    ),
    optionGroups: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        description,
        kind: z.enum(["single", "multiple"]),
        required: z.boolean(),
        sourceRefs: refs,
        when: z.object({ groupId: z.string(), optionIds: refs }).optional(),
        replacedBy: z.object({ crossSlot: z.literal("drink"), optionIds: refs }).optional(),
        options: z.array(
          z.object({
            id: z.string(),
            label: z.string(),
            description,
            pricePence: z.number().int().nonnegative().nullable(),
            available: z.boolean(),
            unavailableReason: z.string().optional(),
            sourceRefs: refs,
          }),
        ),
      }),
    ),
    upsells: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        description,
        optionGroupId: z.string().optional(),
        targetBrandId: brandId.optional(),
        targetSectionId: z.string().optional(),
        sourceRefs: refs,
      }),
    ),
  })
  .superRefine((value, context) => {
    const ids = new Set<string>();
    const sections = new Set<string>();
    for (const section of value.sections) {
      if (sections.has(section.id))
        context.addIssue({ code: "custom", message: "Duplicate menu section." });
      sections.add(section.id);
      for (const item of section.items) {
        if (ids.has(item.id))
          context.addIssue({ code: "custom", message: "Duplicate menu product." });
        ids.add(item.id);
        if (isSimpleProductSku(item.id) || item.publication !== undefined) {
          if (
            !isSimpleProductSku(item.id) ||
            !item.publication ||
            item.publication.brandId !== value.id ||
            item.publication.sectionId !== section.id ||
            item.optionGroupIds.length ||
            item.priceVariants !== undefined ||
            item.replacementPricePence !== null ||
            item.replacementLabel !== undefined ||
            item.promotion !== undefined ||
            item.availableOptionIds?.length ||
            item.sourceRefs.length ||
            item.pricePence === null ||
            item.available !== true ||
            item.foodInformation?.status !== "reviewed"
          )
            context.addIssue({
              code: "custom",
              message: "Simple product has an unsupported identity or choices.",
            });
        } else {
          const reviewed = findLaunchMenuItem(value.id, item.id);
          if (!reviewed || reviewed.section.id !== section.id)
            context.addIssue({ code: "custom", message: "Unknown source menu identity." });
        }
      }
    }
  });
export const catalogueSchema = z
  .object({
    catalogueVersion: z.literal(2),
    brands: z.array(brand).min(1).max(5),
    priceRevision: z.literal(LAUNCH_MENU_PRICE_REVISION),
    notice: z.string(),
  })
  .refine((value) => new Set(value.brands.map((entry) => entry.id)).size === value.brands.length, {
    message: "Duplicate menu brand.",
  });
export type MenuCatalogue = {
  catalogueVersion: 2;
  brands: LaunchMenuBrand[];
  priceRevision: string;
  notice: string;
};

export type SaleSelection = {
  picks: {
    brandId: string;
    itemId: string;
    quantity: number;
    selections: Record<string, string[]>;
    crossSelections?: {
      slot: "side" | "drink";
      mode: "upgrade" | "extra";
      brandId: "loadd" | "moktl";
      itemId: string;
    }[];
  }[];
  fulfilment: "pickup" | "curbside";
  vehicle?: { make: string; colour: string; registrationLast4: string };
  packing: {
    cutleryRequested: boolean;
    separateBags: boolean;
    bagCount: number;
    allocations: { lineId: string; bag: number; quantity: number }[];
  };
};
