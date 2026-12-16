import { z } from "zod";
export const brands = [
  "paratique",
  "tarka-box",
  "souvano",
  "loadd",
  "skorch",
  "dulcis",
  "tavo-chicken",
  "icova",
  "moktl",
  "vyta",
  "pastarivo",
  "nusara",
  "rise-and-griddle",
] as const;
const uuid = z.string().uuid();
const line = z
  .object({
    menu_item_id: uuid,
    qty: z.number().int().min(1).max(20),
    modifier_ids: z.array(uuid).max(20),
  })
  .strict();
export const operation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("menu") }).strict(),
  z
    .object({
      action: z.literal("pay"),
      attempt: uuid,
      expected: z.number().int().positive().max(1000000),
      type: z.enum(["collection", "delivery"]),
      items: z.array(line).min(1).max(50),
      customer_name: z.string().trim().min(1).max(100),
      customer_phone: z
        .string()
        .trim()
        .regex(/^[+0-9 ()-]{7,25}$/),
      customer_email: z.string().email().max(200),
      address_line1: z.string().trim().max(200),
      city: z.string().trim().max(80),
      postcode: z.string().trim().max(12),
    })
    .strict(),
  z
    .object({
      action: z.literal("status"),
      order_id: uuid,
      tracking_token: z.string().regex(/^[\w-]{43}$/),
    })
    .strict(),
]);
export type Operation = z.infer<typeof operation>;
const option = z.object({
  id: uuid,
  name: z.string(),
  price_cents: z.number().int(),
  group_name: z.string().nullable(),
  group_type: z.string().nullable(),
  required: z.boolean().nullable(),
  min_selections: z.number().nullable(),
  max_selections: z.number().nullable(),
  is_exclusive: z.boolean().nullable(),
});
export const menu = z.object({
  minimum: z.number().int().nonnegative(),
  delivery: z.number().int().nonnegative(),
  free: z.number().int().nonnegative().nullable(),
  items: z
    .array(
      z.object({
        id: uuid,
        name: z.string(),
        brand: z.enum(brands),
        price: z.number().int().positive(),
        description: z.string(),
        allergens: z.array(z.string()),
        options: z.array(option),
      }),
    )
    .min(1),
});
export type Menu = z.infer<typeof menu>;
export const receipt = z.object({
  order_id: uuid,
  tracking_token: z.string().regex(/^[\w-]{43}$/),
  checkout_id: z.string().min(1),
  total: z.number().int().positive(),
  number: z.string(),
});
export type Receipt = z.infer<typeof receipt>;
export const payment = z.object({ paid: z.boolean(), status: z.string() });
