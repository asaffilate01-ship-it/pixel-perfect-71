import { z } from "zod";

const identity = z.string().min(1).max(200).refine((s) => s === s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s));
const text = (max: number) => z.string().max(max).refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s));
const time = z.iso.datetime({ offset: true });
const version = z.number().int().positive().safe();
export const ASSISTED_MARKETPLACE_PLATFORMS = ["uber_eats", "just_eat", "deliveroo"] as const;
export type AssistedMarketplacePlatform = (typeof ASSISTED_MARKETPLACE_PLATFORMS)[number];
export const ASSISTED_MARKETPLACE_NAMES: Record<AssistedMarketplacePlatform, string> = {
  uber_eats: "Uber Eats", just_eat: "Just Eat", deliveroo: "Deliveroo",
};
export const assistedUberSnapshotSchema = z.strictObject({
  displayReference: identity.refine((s) => s.length <= 80),
  fulfilment: z.enum(["collection", "platform_delivery"]),
  placedAt: time,
  notBefore: time.nullable(),
  notes: text(1000),
  items: z.array(z.strictObject({
    name: text(160).refine((s) => s.trim().length > 0),
    quantity: z.number().int().min(1).max(99),
    modifiers: text(500),
    instructions: text(500),
  })).min(1).max(40),
}).refine((v) => !v.notBefore || Date.parse(v.notBefore) >= Date.parse(v.placedAt));
export type AssistedUberSnapshot = z.infer<typeof assistedUberSnapshotSchema>;
export const assistedUberOrderSchema = z.strictObject({
  id: z.uuid(),
  connectorId: z.uuid(),
  externalOrderId: identity,
  snapshot: assistedUberSnapshotSchema,
  state: z.enum(["review", "preparing", "packed", "ready_recorded", "handover_recorded", "cancelled"]),
  readyPositions: z.array(z.number().int().min(1).max(40)).max(40),
  checkedAt: time.nullable(),
  version,
  updatedAt: time,
}).refine((o) =>
  new Set(o.readyPositions).size === o.readyPositions.length &&
  o.readyPositions.every((p) => p <= o.snapshot.items.length) &&
  (!["packed", "ready_recorded", "handover_recorded"].includes(o.state) ||
    o.readyPositions.length === o.snapshot.items.length) &&
  (["review", "cancelled"].includes(o.state) || o.checkedAt !== null),
);
export type AssistedUberOrder = z.infer<typeof assistedUberOrderSchema>;
export const assistedUberBoardSchema = z.strictObject({
  tenantId: z.uuid(),
  locationId: z.uuid(),
  checkedAt: time,
  connections: z.array(z.strictObject({
    id: z.uuid(), label: z.string(), storeId: identity, station: z.string(),
    // The older Uber-only board has no platform field.
    platform: z.enum(ASSISTED_MARKETPLACE_PLATFORMS).default("uber_eats"),
    brand: z.string().nullable(), available: z.boolean(),
  })).max(100),
  orders: z.array(assistedUberOrderSchema).max(100),
  limited: z.boolean(),
});
export type AssistedUberBoard = z.infer<typeof assistedUberBoardSchema>;
export const assistedUberStateLabels = {
  review: "Awaiting source check",
  preparing: "Preparing · staff checked",
  packed: "Packed locally",
  ready_recorded: "Ready recorded by staff",
  handover_recorded: "Physical handover recorded",
  cancelled: "Cancellation recorded by staff",
} as const;

export function assistedUberFresh(at: string | null, now: number, maxAge: number) {
  const age = at === null ? NaN : now - Date.parse(at);
  return Number.isFinite(age) && age >= -5_000 && age <= maxAge;
}
export function assistedUberActions(order: AssistedUberOrder, available: boolean, now: number) {
  const active = !["handover_recorded", "cancelled"].includes(order.state);
  const due = !order.snapshot.notBefore || Date.parse(order.snapshot.notBefore) <= now;
  const checked = assistedUberFresh(order.checkedAt, now, 15 * 60_000);
  return {
    verify: available && active && due,
    item: available && due && checked && order.state === "preparing",
    pack: available && checked && order.state === "preparing" &&
      order.readyPositions.length === order.snapshot.items.length,
    ready: available && checked && order.state === "packed",
    handover: available && checked && order.state === "ready_recorded",
    cancel: active,
  };
}

/** Text only; never sent to a printer as a paid direct order. */
export function assistedUberKitchenSlip(order: AssistedUberOrder, brand: string, station: string, platform: AssistedMarketplacePlatform = "uber_eats") {
  const name = ASSISTED_MARKETPLACE_NAMES[platform];
  return [
    "MEALDECK · " + name.toUpperCase() + " UK",
    "STAFF TRANSCRIPTION — CHECK ORIGINAL MERCHANT ORDER",
    brand + " · " + station,
    "Order " + order.snapshot.displayReference,
    "Source ID " + order.externalOrderId,
    order.snapshot.fulfilment === "collection" ? "Customer collection" : name + " courier",
    ...order.snapshot.items.flatMap((item) => [
      item.quantity + " × " + item.name,
      ...(item.modifiers ? ["  Modifiers: " + item.modifiers] : []),
      ...(item.instructions ? ["  Instructions: " + item.instructions] : []),
    ]),
    ...(order.snapshot.notes ? ["Food notes: " + order.snapshot.notes] : []),
    "Not a payment receipt, provider acceptance or delivery confirmation.",
  ].join("\n");
}
