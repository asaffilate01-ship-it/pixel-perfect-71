import { normaliseUkPostcode, OWN_DRIVER_RADIUS_METRES } from "./mealdeck-own-driver-delivery";

/**
 * Explain rejected local delivery checks without conflating a postcode that
 * cannot be verified with a postcode genuinely outside the 3-mile radius.
 * No geocoding, eligibility or payment decision is made here.
 */
export function deliveryAreaRejectionMessage(distanceMetres: number | null): string {
  return distanceMetres === null || distanceMetres <= OWN_DRIVER_RADIUS_METRES
    ? "We couldn't verify this as a current postcode. It may no longer be in use, may be newly issued, or the lookup may be unavailable. Check the postcode for your address."
    : "This postcode is outside MealDeck's 3-mile delivery area. You can choose collection or kerbside pickup.";
}

/** Validate only presentation readback. Checkout still verifies the canonical address, price and availability on the server. */
export function parseDeliveryAreaReadback(value: unknown, expectedPostcode: string): { postcode: string; eligible: boolean; distanceMetres: number | null } | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || normaliseUkPostcode(expectedPostcode) !== expectedPostcode) return null;
  const { postcode, eligible, distanceMetres } = value as { postcode?: unknown; eligible?: unknown; distanceMetres?: unknown };
  if (postcode !== expectedPostcode || typeof eligible !== "boolean") return null;
  if (distanceMetres === null) return eligible ? null : { postcode, eligible, distanceMetres };
  if (typeof distanceMetres !== "number" || !Number.isSafeInteger(distanceMetres) || distanceMetres < 0 || (eligible && distanceMetres > OWN_DRIVER_RADIUS_METRES)) return null;
  return { postcode, eligible, distanceMetres };
}
