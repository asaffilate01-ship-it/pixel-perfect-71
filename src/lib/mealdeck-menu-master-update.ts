import { z } from "zod";
import type { OpsMenuItem } from "./mealdeck-ops-types";

const pence = z.number().int().min(0).max(1_000_000);
const expectedSchema = z.strictObject({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable(),
  price_pence: pence,
  active: z.boolean(),
});
const proposedSchema = z.strictObject({
  name: z.string().trim().min(1).max(140),
  description: z.string().max(2000).nullable(),
  pricePence: pence,
  active: z.boolean(),
});
const inputSchema = z.strictObject({
  p_tenant: z.uuid(),
  p_item: z.uuid(),
  p_name: proposedSchema.shape.name,
  p_description: proposedSchema.shape.description,
  p_price_pence: pence,
  p_active: z.boolean(),
  p_expected: expectedSchema,
});
const resultSchema = z.strictObject({
  version: z.literal(1),
  tenantId: z.uuid(),
  itemId: z.uuid(),
  saved: expectedSchema,
});

export type MenuMasterExpected = z.infer<typeof expectedSchema>;
export type MenuMasterProposed = z.infer<typeof proposedSchema>;
export type MenuMasterUpdateInput = z.infer<typeof inputSchema>;

/** Keep the exact reviewed database values. Null is different from an empty
 * description; local price overrides, allergens and visibility are independent. */
export function menuMasterExpected(
  item: Pick<OpsMenuItem, "item_name" | "description" | "price_pence" | "active">,
): MenuMasterExpected {
  return expectedSchema.parse({
    name: item.item_name,
    description: item.description,
    price_pence: item.price_pence,
    active: item.active,
  });
}

/** The before item must be captured before a deactivation changes active:false. */
export function buildMenuMasterUpdateInput(
  tenantId: string,
  beforeItem: Pick<OpsMenuItem, "item_id" | "item_name" | "description" | "price_pence" | "active">,
  proposed: MenuMasterProposed,
): MenuMasterUpdateInput {
  const next = proposedSchema.parse(proposed);
  return inputSchema.parse({
    p_tenant: tenantId,
    p_item: beforeItem.item_id,
    p_name: next.name,
    p_description: next.description,
    p_price_pence: next.pricePence,
    p_active: next.active,
    p_expected: menuMasterExpected(beforeItem),
  });
}

/** A generic true or an unrelated saved row does not confirm this exact edit. */
export function verifyMenuMasterUpdateResult(input: MenuMasterUpdateInput, value: unknown): true {
  const request = inputSchema.parse(input);
  const result = resultSchema.safeParse(value);
  if (
    !result.success ||
    result.data.tenantId !== request.p_tenant ||
    result.data.itemId !== request.p_item ||
    result.data.saved.name !== request.p_name ||
    result.data.saved.description !== request.p_description ||
    result.data.saved.price_pence !== request.p_price_pence ||
    result.data.saved.active !== request.p_active
  )
    throw new Error(
      "The product change could not be verified. Reload the saved menu before making another change.",
    );
  return true;
}
