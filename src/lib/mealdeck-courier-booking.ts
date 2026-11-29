import { z } from "zod";

export const EXTERNAL_COURIER_PROVIDERS = ["uber_direct", "just_eat_go"] as const;
export const COURIER_BOOKING_STATES = [
  "prepared",
  "submitting",
  "uncertain",
  "booked",
  "rejected",
  "delivered",
  "cancelled",
  "returning",
  "returned",
  "failed",
] as const;
export const COURIER_BOOKING_STATE_LABELS: Record<(typeof COURIER_BOOKING_STATES)[number], string> =
  {
    prepared: "Saved — awaiting submission",
    submitting: "Submission started — check provider status",
    uncertain: "Needs recovery — do not book another courier",
    booked: "Booking confirmed",
    rejected: "Request rejected — needs review",
    delivered: "Provider reports delivered",
    cancelled: "Provider reports cancelled",
    returning: "Courier returning the order",
    returned: "Provider reports returned",
    failed: "Provider reports delivery failed",
  };
export const COURIER_PROVIDER_STATUS_LABELS = {
  unknown: "Status not verified",
  created: "Delivery created",
  pickup: "Courier collecting",
  dropoff: "Courier delivering",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returning: "Returning to kitchen",
  returned: "Returned to kitchen",
  failed: "Delivery failed",
} as const;
const timestamp = z.iso.datetime({ offset: true });
export const courierBookingSummarySchema = z
  .strictObject({
    attemptId: z.uuid(),
    orderId: z.uuid(),
    orderNumber: z.string().min(1).max(40).nullable(),
    provider: z.enum(EXTERNAL_COURIER_PROVIDERS),
    state: z.enum(COURIER_BOOKING_STATES),
    providerStatus: z.enum(
      Object.keys(COURIER_PROVIDER_STATUS_LABELS) as [
        keyof typeof COURIER_PROVIDER_STATUS_LABELS,
        ...Array<keyof typeof COURIER_PROVIDER_STATUS_LABELS>,
      ],
    ),
    version: z.number().int().positive().safe(),
    amountPence: z.number().int().nonnegative().max(100_000),
    currency: z.literal("GBP"),
    reference: z.string().regex(/^md_[0-9a-f]{32}$/),
    providerBookingId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
    lastVerifiedAt: timestamp.nullable(),
  })
  .refine((value) => value.reference === "md_" + value.attemptId.replaceAll("-", ""))
  .refine(
    (value) =>
      !["booked", "delivered", "cancelled", "returning", "returned", "failed"].includes(
        value.state,
      ) ||
      (value.providerBookingId !== null && value.lastVerifiedAt !== null),
  );

export const courierBookingResponseSchema = z.strictObject({
  tenantId: z.uuid(),
  locationId: z.uuid(),
  serverTime: timestamp,
  booking: courierBookingSummarySchema,
});
export const courierBookingBoardSchema = z
  .strictObject({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    serverTime: timestamp,
    limit: z.literal(100),
    hasMore: z.boolean(),
    bookings: z.array(courierBookingSummarySchema).max(100),
  })
  .refine(
    (value) =>
      new Set(value.bookings.map((booking) => booking.orderId)).size === value.bookings.length,
  );

export type CourierBookingSummary = z.infer<typeof courierBookingSummarySchema>;
export type CourierBookingBoard = z.infer<typeof courierBookingBoardSchema>;
export type ExternalCourierProvider = (typeof EXTERNAL_COURIER_PROVIDERS)[number];

/** A poll started before a mutation must not erase its reservation or regress
 * its version. An intent remains the same order's owner even when terminal. */
export function retainCourierBookingVersions(
  previous: readonly CourierBookingSummary[],
  incoming: readonly CourierBookingSummary[],
): CourierBookingSummary[] {
  const records = new Map(previous.map((booking) => [booking.orderId, booking]));
  for (const booking of incoming) {
    const current = records.get(booking.orderId);
    if (!current || (current.attemptId === booking.attemptId && booking.version >= current.version))
      records.set(booking.orderId, booking);
  }
  return [...records.values()];
}
