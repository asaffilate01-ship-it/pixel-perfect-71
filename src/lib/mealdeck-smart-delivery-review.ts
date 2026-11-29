import { z } from "zod";
import { COURIER_PROVIDERS } from "./mealdeck-courier-orchestration";
import { SMART_DELIVERY_REASONS } from "./mealdeck-smart-delivery";
import { EXTERNAL_COURIER_PROVIDERS } from "./mealdeck-courier-booking";

const reason = z.enum(
  Object.keys(SMART_DELIVERY_REASONS) as [
    keyof typeof SMART_DELIVERY_REASONS,
    ...Array<keyof typeof SMART_DELIVERY_REASONS>,
  ],
);
const quote = z.strictObject({
  provider: z.enum(COURIER_PROVIDERS),
  amountPence: z.number().int().min(0).max(10_000_000),
  pickupMinutes: z.number().int().min(0).max(360),
  estimatedMinutes: z.number().int().min(1).max(360),
  expiresAt: z.iso.datetime({ offset: true }),
});

/** Deliberately excludes addresses, customer contacts, tokens and provider quote IDs. */
export const smartDeliveryReviewSchema = z
  .strictObject({
    tenantId: z.uuid(),
    locationId: z.uuid(),
    orderId: z.uuid(),
    checkedAt: z.iso.datetime({ offset: true }),
    status: z.enum(["selected", "blocked", "no_eligible_provider"]),
    reason: z.union([reason, z.literal("selected"), z.literal("no_eligible_provider")]),
    selected: quote.nullable(),
    selectedDriverId: z.uuid().nullable(),
    providers: z
      .array(
        z.strictObject({
          provider: z.enum(COURIER_PROVIDERS),
          eligible: z.boolean(),
          reasons: z.array(reason).max(20),
          quote: quote.nullable(),
        }),
      )
      .max(5),
    booked: z.literal(false),
    bookingProviders: z.array(z.enum(EXTERNAL_COURIER_PROVIDERS)).max(2).default([]),
  })
  .refine((value) => (value.status === "selected") === (value.selected !== null))
  .refine((value) => value.selectedDriverId === null || value.selected?.provider === "own_fleet")
  .refine(
    (value) => new Set(value.providers.map((row) => row.provider)).size === value.providers.length,
  );

export type SmartDeliveryReview = z.infer<typeof smartDeliveryReviewSchema>;
