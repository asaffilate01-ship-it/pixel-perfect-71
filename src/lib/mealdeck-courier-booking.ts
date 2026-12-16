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
export const courierBookingRecoverySchema = z.strictObject({
  revision: z.number().int().positive().safe(),
  status: z.enum(["waiting", "checking", "retrying", "needs_attention", "current", "disabled"]),
  lastAttemptAt: timestamp.nullable(),
  lastSuccessAt: timestamp.nullable(),
  nextCheckAt: timestamp.nullable(),
  failures: z.number().int().nonnegative().safe(),
  problem: z
    .enum([
      "provider_unavailable",
      "identity_mismatch",
      "original_reference_required",
      "configuration_changed",
      "response_uncertain",
      "recovery_conflict",
    ])
    .nullable(),
});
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
    recovery: courierBookingRecoverySchema.nullable().optional(),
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
// This response is only for the separately approved automatic KDS path.
export const automaticCourierBookingResponseSchema = z.union([
  courierBookingResponseSchema,
  z.strictObject({ automatic: z.literal("disabled") }),
]);

export const courierBookingBoardSchema = z
  .strictObject({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    serverTime: timestamp,
    limit: z.literal(100),
    hasMore: z.boolean(),
    roadSummary: z.strictObject({
      orders: z.number().int().nonnegative(), free: z.number().int().nonnegative(),
      fees: z.number().int().nonnegative(), cost: z.number().int().nonnegative(),
    }).optional(),
    bookings: z.array(courierBookingSummarySchema).max(100),
  })
  .refine(
    (value) =>
      new Set(value.bookings.map((booking) => booking.orderId)).size === value.bookings.length,
  );

export type CourierBookingSummary = z.infer<typeof courierBookingSummarySchema>;
export type CourierBookingBoard = z.infer<typeof courierBookingBoardSchema>;
export type ExternalCourierProvider = (typeof EXTERNAL_COURIER_PROVIDERS)[number];
export const COURIER_BOOKING_QUEUES = ["all", "needs_attention", "active", "completed"] as const;
export type CourierBookingQueue = (typeof COURIER_BOOKING_QUEUES)[number];
export const COURIER_BOOKING_QUEUE_LABELS: Record<CourierBookingQueue, string> = {
  all: "All bookings",
  needs_attention: "Needs attention",
  active: "Active",
  completed: "Provider delivered",
};
export type CourierBookingFilters = {
  provider: "all" | ExternalCourierProvider;
  queue: CourierBookingQueue;
  search: string;
};

/** Work queues describe provider evidence and operational follow-up, not KDS
 * completion or permission to release the order to another courier. */
export function courierBookingWorkQueue(
  booking: CourierBookingSummary,
): Exclude<CourierBookingQueue, "all"> {
  if (booking.recovery?.status === "needs_attention") return "needs_attention";
  if (booking.state === "delivered") return "completed";
  return booking.state === "booked" ? "active" : "needs_attention";
}

/** Display filtering never changes the original reservation collection. Counts
 * apply to the loaded provider/search result before selecting a work queue. */
export function filterCourierBookingRegister(
  bookings: readonly CourierBookingSummary[],
  filters: CourierBookingFilters,
): { bookings: CourierBookingSummary[]; counts: Record<CourierBookingQueue, number> } {
  const search = filters.search.trim().toLocaleLowerCase("en-GB");
  const matching = bookings.filter(
    (booking) =>
      (filters.provider === "all" || booking.provider === filters.provider) &&
      (!search ||
        [booking.orderNumber, booking.reference, booking.providerBookingId].some((reference) =>
          reference?.toLocaleLowerCase("en-GB").includes(search),
        )),
  );
  const counts: Record<CourierBookingQueue, number> = {
    all: matching.length,
    needs_attention: 0,
    active: 0,
    completed: 0,
  };
  for (const booking of matching) counts[courierBookingWorkQueue(booking)]++;
  return {
    bookings: matching.filter(
      (booking) => filters.queue === "all" || courierBookingWorkQueue(booking) === filters.queue,
    ),
    counts,
  };
}

/** A poll started before a mutation must not erase its reservation or regress
 * its version. Recovery has its own revision because a GET-only worker can
 * update its health without changing the verified booking. Merge those two
 * versions independently, but never across different attempts for an order. */
export function retainCourierBookingVersions(
  previous: readonly CourierBookingSummary[],
  incoming: readonly CourierBookingSummary[],
): CourierBookingSummary[] {
  const records = new Map(previous.map((booking) => [booking.orderId, booking]));
  for (const booking of incoming) {
    const current = records.get(booking.orderId);
    if (!current) {
      records.set(booking.orderId, booking);
      continue;
    }
    if (current.attemptId !== booking.attemptId) continue;
    const latestBooking = booking.version >= current.version ? booking : current;
    const currentRecoveryRevision = current.recovery?.revision ?? 0;
    const incomingRecoveryRevision = booking.recovery?.revision ?? 0;
    const latestRecovery =
      incomingRecoveryRevision > currentRecoveryRevision
        ? booking.recovery
        : currentRecoveryRevision > incomingRecoveryRevision
          ? current.recovery
          : latestBooking.recovery;
    records.set(
      booking.orderId,
      latestRecovery === latestBooking.recovery
        ? latestBooking
        : { ...latestBooking, recovery: latestRecovery },
    );
  }
  return [...records.values()];
}
