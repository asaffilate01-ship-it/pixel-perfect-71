import { parseOwnDriverAddress } from "./mealdeck-own-driver-delivery";
import { readSmartDeliveryConfiguration } from "./mealdeck-smart-delivery.server";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";
import { roadBand } from "./mealdeck-road-delivery";
import { readUberCheckoutFunding } from "./mealdeck-uber-checkout-pricing.server";

export function roadReady(env: MealDeckRuntimeEnv) {
  return !!(env["MEALDECK_GOOGLE_ROUTES_KEY"] &&
    env["MEALDECK_UBER_DIRECT_CHECKOUT_FUNDING"] === "road_bands" &&
    env["MEALDECK_UBER_DIRECT_CLIENT_ID"] && env["MEALDECK_UBER_DIRECT_CLIENT_SECRET"] &&
    env["MEALDECK_UBER_DIRECT_CUSTOMER_ID"] && readUberCheckoutFunding(env));
}

export async function roadDistance(input: unknown, env: MealDeckRuntimeEnv, fetcher: typeof fetch) {
  const address = parseOwnDriverAddress(input);
  if (!address || !roadReady(env)) return null;
  try {
    const { pickup, deliveryCity } = readSmartDeliveryConfiguration(env);
    const origin = [...pickup.addressLines, pickup.city, pickup.postalCode, "UK"].join(", ");
    const destination = [address.doorNumber + " " + address.roadName, address.addressLine2,
      deliveryCity, address.postcode, "UK"].filter(Boolean).join(", ");
    const r = await fetcher("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": env["MEALDECK_GOOGLE_ROUTES_KEY"]!,
        "X-Goog-FieldMask": "routes.distanceMeters,fallbackInfo" },
      body: JSON.stringify({ origin: { address: origin }, destination: { address: destination },
        travelMode: "DRIVE", routingPreference: "TRAFFIC_UNAWARE", regionCode: "gb" }),
    });
    if (!r.ok) return null;
    const data = await r.json() as { routes?: { distanceMeters?: number }[]; fallbackInfo?: unknown };
    const metres = data.routes?.[0]?.distanceMeters;
    if (data.fallbackInfo || data.routes?.length !== 1 || !metres || !Number.isSafeInteger(metres) || metres < 1) return null;
    return roadBand(metres) ? metres : "outside";
  } catch { return null; }
}
