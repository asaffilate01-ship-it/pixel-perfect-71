import { COURIER_PROVIDERS, type CourierProvider } from "./mealdeck-courier-orchestration";
import type { DeliveryQuote } from "./mealdeck-delivery-selection";

/** These records are assembled from authenticated server/database evidence only.
 * An external marketplace's prepaid proof is not a MealDeck card payment. */
export type SmartDeliveryOrder = {
  tenantId: string;
  locationId: string;
  orderId: string;
  source: "mealdeck" | "deliveroo" | "uber_eats" | "just_eat";
  fulfilment: "delivery" | "pickup" | "kerbside";
  deliveryResponsibility: "mealdeck" | "marketplace" | "unknown";
  paymentVerified: boolean;
  accepted: boolean;
  allItemsReady: boolean;
  packingConfirmed: boolean;
  cancelled: boolean;
  bookingState: "none" | "requesting" | "uncertain" | "booked" | "failed" | "cancelled" | "delivered";
  currency: "GBP";
  /** SHA-256 of the frozen, scoped pickup/dropoff request, never an address. */
  addressFingerprint: string;
  requiredBagCapacity: number;
  /** Exact verified distance from the kitchen. Missing distance excludes own fleet. */
  deliveryDistanceMetres: number | null;
};

export type SmartDeliveryPolicy = {
  maximumCostPence: number;
  maximumPickupMinutes: number;
  maximumDeliveryMinutes: number;
  maximumQuoteAgeSeconds: number;
  minQuoteValiditySeconds: number;
};

export type OwnDriverAvailability = {
  tenantId: string;
  locationId: string;
  driverId: string;
  approved: boolean;
  onShift: boolean;
  activeJobs: number;
  capacityJobs: number;
  capacityBags: number;
  /** Required for batching with active jobs; absence never means an empty car. */
  activeBagLoad?: number;
  observedAt: string;
};

export type SmartCourierQuote = DeliveryQuote & {
  tenantId: string;
  locationId: string;
  orderId: string;
  addressFingerprint: string;
  quotedAt: string;
  pickupMinutes: number;
  /** Only a reviewed provider contract or approved own-driver cost can set all_in. */
  priceBasis: "all_in" | "unverified";
  ownDriver?: OwnDriverAvailability;
};

export type SmartCourierCandidate = {
  provider: CourierProvider;
  enabled: boolean;
  connected: boolean;
  quote: SmartCourierQuote | null;
};

export const SMART_DELIVERY_PROVIDER_ORDER: readonly CourierProvider[] = [
  "own_fleet", "uber_direct", "just_eat_go", "deliveroo_express", "stuart",
];

export const SMART_DELIVERY_REASONS = {
  invalid_order: "The order details could not be verified.",
  invalid_policy: "A manager must configure the delivery cost and time limits.",
  not_delivery: "Collection orders do not need a courier.",
  marketplace_delivery: "The marketplace is arranging this delivery.",
  unknown_responsibility: "Confirm who is responsible for delivery before requesting a courier.",
  payment_unverified: "Payment or marketplace prepayment is not verified.",
  order_cancelled: "This order is cancelled.",
  kitchen_not_ready: "Accept the order, finish every item and confirm sealed packing first.",
  booking_exists: "A delivery request already exists. Resolve that request before booking again.",
  disabled: "Switched off for new delivery requests.",
  not_connected: "Provider or own-driver costing is not commissioned.",
  duplicate_provider: "Conflicting provider configuration needs review.",
  no_quote: "No current quote is available.",
  scope_mismatch: "The quote belongs to different order or address details.",
  invalid_quote: "The provider quote is incomplete or invalid.",
  price_unverified: "The full cost including taxes and fees is not verified.",
  not_serviceable: "This provider cannot serve the delivery address.",
  stale_quote: "The quote needs refreshing.",
  expired_quote: "The quote has expired or is too close to expiry.",
  over_budget: "The quoted cost exceeds the configured limit.",
  pickup_too_late: "The estimated pickup exceeds the configured limit.",
  delivery_too_late: "The estimated delivery exceeds the configured limit.",
  driver_unavailable: "No currently approved driver with available capacity is verified.",
  outside_own_area: "Own delivery requires a verified address within 3 miles.",
} as const;

export type SmartDeliveryReason = keyof typeof SMART_DELIVERY_REASONS;
export type SmartDeliveryDecision = {
  status: "selected" | "blocked" | "no_eligible_provider";
  reason: SmartDeliveryReason | "selected" | "no_eligible_provider";
  selected: SmartCourierQuote | null;
  ranked: SmartCourierQuote[];
  providers: { provider: CourierProvider; eligible: boolean; reasons: SmartDeliveryReason[] }[];
};

const uuid = (value: unknown): value is string => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const fingerprint = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const integer = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const time = (value: unknown) => typeof value === "string" ? Date.parse(value) : Number.NaN;

function orderBlock(order: SmartDeliveryOrder, policy: SmartDeliveryPolicy, now: number): SmartDeliveryReason | null {
  if (!Number.isFinite(now) || !order || !uuid(order.tenantId) || !uuid(order.locationId) ||
      !uuid(order.orderId) || !fingerprint(order.addressFingerprint) || order.currency !== "GBP" ||
      !["mealdeck", "deliveroo", "uber_eats", "just_eat"].includes(order.source) ||
      !["delivery", "pickup", "kerbside"].includes(order.fulfilment) ||
      !integer(order.requiredBagCapacity, 1, 100) ||
      (order.deliveryDistanceMetres !== null && !integer(order.deliveryDistanceMetres, 0)) ||
      [order.paymentVerified, order.accepted, order.allItemsReady, order.packingConfirmed,
        order.cancelled].some(value => typeof value !== "boolean")) return "invalid_order";
  if (!policy || !integer(policy.maximumCostPence, 0) ||
      !integer(policy.maximumPickupMinutes, 1, 180) ||
      !integer(policy.maximumDeliveryMinutes, 1, 360) ||
      !integer(policy.maximumQuoteAgeSeconds, 1, 300) ||
      !integer(policy.minQuoteValiditySeconds, 1, 300)) return "invalid_policy";
  if (order.fulfilment !== "delivery") return "not_delivery";
  if (order.deliveryResponsibility === "marketplace") return "marketplace_delivery";
  if (order.deliveryResponsibility !== "mealdeck") return "unknown_responsibility";
  if (order.cancelled) return "order_cancelled";
  if (!order.paymentVerified) return "payment_unverified";
  // Failed/cancelled/uncertain bookings are intentionally not a new-booking permission.
  if (order.bookingState !== "none") return "booking_exists";
  if (!order.accepted || !order.allItemsReady || !order.packingConfirmed) return "kitchen_not_ready";
  return null;
}

function quoteReasons(
  order: SmartDeliveryOrder, policy: SmartDeliveryPolicy,
  candidate: SmartCourierCandidate, now: number,
): SmartDeliveryReason[] {
  if (candidate.enabled !== true) return ["disabled"];
  if (candidate.connected !== true) return ["not_connected"];
  const quote = candidate.quote;
  if (!quote) return ["no_quote"];
  if (quote.tenantId !== order.tenantId || quote.locationId !== order.locationId ||
      quote.orderId !== order.orderId || quote.addressFingerprint !== order.addressFingerprint ||
      quote.provider !== candidate.provider) return ["scope_mismatch"];
  if (typeof quote.quoteId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(quote.quoteId) ||
      quote.currency !== order.currency || !integer(quote.amountPence, 0) ||
      !integer(quote.estimatedMinutes, 1) || !integer(quote.pickupMinutes, 0) ||
      quote.pickupMinutes > quote.estimatedMinutes || typeof quote.serviceable !== "boolean" ||
      !Number.isFinite(time(quote.quotedAt)) || !Number.isFinite(time(quote.expiresAt)) ||
      time(quote.quotedAt) > now || time(quote.expiresAt) <= time(quote.quotedAt) ||
      time(quote.expiresAt) > time(quote.quotedAt) + 30 * 60_000) return ["invalid_quote"];
  const reasons: SmartDeliveryReason[] = [];
  if (quote.priceBasis !== "all_in") reasons.push("price_unverified");
  if (!quote.serviceable) reasons.push("not_serviceable");
  if (time(quote.quotedAt) < now - policy.maximumQuoteAgeSeconds * 1000) reasons.push("stale_quote");
  if (time(quote.expiresAt) <= now + policy.minQuoteValiditySeconds * 1000) reasons.push("expired_quote");
  if (quote.amountPence > policy.maximumCostPence) reasons.push("over_budget");
  if (quote.pickupMinutes > policy.maximumPickupMinutes) reasons.push("pickup_too_late");
  if (quote.estimatedMinutes > policy.maximumDeliveryMinutes) reasons.push("delivery_too_late");
  if (candidate.provider === "own_fleet") {
    if (order.deliveryDistanceMetres === null || order.deliveryDistanceMetres > 4828)
      reasons.push("outside_own_area");
    const driver = quote.ownDriver;
    const activeBagLoad = driver?.activeBagLoad ?? (driver?.activeJobs === 0 ? 0 : null);
    if (!driver || driver.tenantId !== order.tenantId || driver.locationId !== order.locationId ||
        !uuid(driver.driverId) || driver.approved !== true || driver.onShift !== true ||
        !integer(driver.activeJobs, 0) || !integer(driver.capacityJobs, 1) ||
        driver.activeJobs >= driver.capacityJobs || !integer(driver.capacityBags, 1) ||
        !integer(activeBagLoad, 0) || activeBagLoad > driver.capacityBags ||
        (driver.activeJobs === 0 && activeBagLoad !== 0) ||
        driver.capacityBags - activeBagLoad < order.requiredBagCapacity || !Number.isFinite(time(driver.observedAt)) ||
        time(driver.observedAt) > now || time(driver.observedAt) < now - 60_000)
      reasons.push("driver_unavailable");
  } else if (quote.ownDriver) {
    reasons.push("invalid_quote");
  }
  return reasons;
}

/** Read-only server recommendation. It never creates a delivery or changes an order.
 * A booking must recheck these facts under the existing durable per-order lock. */
export function evaluateSmartDelivery(
  order: SmartDeliveryOrder,
  policy: SmartDeliveryPolicy,
  candidates: readonly SmartCourierCandidate[],
  nowIso: string,
): SmartDeliveryDecision {
  const now = time(nowIso);
  const blocked = orderBlock(order, policy, now);
  if (blocked) return { status: "blocked", reason: blocked, selected: null, ranked: [], providers: [] };
  const ranked: SmartCourierQuote[] = [];
  const providers = SMART_DELIVERY_PROVIDER_ORDER.map(provider => {
    const rows = candidates.filter(candidate => candidate && candidate.provider === provider);
    const reasons: SmartDeliveryReason[] = rows.length > 1 ? ["duplicate_provider"] :
      rows.length === 0 ? ["disabled"] : quoteReasons(order, policy, rows[0]!, now);
    const eligible = reasons.length === 0;
    if (eligible) ranked.push(rows[0]!.quote!);
    return { provider, eligible, reasons };
  });
  // Integer cost first, then complete delivery ETA; provider order is deterministic.
  ranked.sort((a, b) => a.amountPence - b.amountPence ||
    a.estimatedMinutes - b.estimatedMinutes || a.pickupMinutes - b.pickupMinutes ||
    SMART_DELIVERY_PROVIDER_ORDER.indexOf(a.provider) - SMART_DELIVERY_PROVIDER_ORDER.indexOf(b.provider) ||
    a.quoteId.localeCompare(b.quoteId));
  const selected = ranked[0] ?? null;
  return { status: selected ? "selected" : "no_eligible_provider",
    reason: selected ? "selected" : "no_eligible_provider", selected, ranked, providers };
}

/** Keep arbitrary provider labels out of server configuration and UI projections. */
export function isCourierProvider(value: unknown): value is CourierProvider {
  return typeof value === "string" && COURIER_PROVIDERS.some(provider => provider === value);
}
