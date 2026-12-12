import type { ExternalCourierProvider } from "./mealdeck-courier-booking";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

export function courierBookingProviderEnabled(
  env: MealDeckRuntimeEnv,
  provider: ExternalCourierProvider,
): boolean {
  const prefix = provider === "uber_direct" ? "MEALDECK_UBER_DIRECT" : "MEALDECK_JUST_EAT_GO";
  return (
    env["MEALDECK_COURIER_BOOKING_ENABLED"] === "true" &&
    env["MEALDECK_COURIER_BOOKING_APPROVAL"] === "signed-off" &&
    env[prefix + "_BOOKING_APPROVAL"] === "signed-off"
  );
}

/** Automatic Uber dispatch has no default financial authority. A missing,
 * malformed or unsigned ceiling disables it, even if staff booking is live. */
export function uberAutomaticDispatchCeiling(env: MealDeckRuntimeEnv): number | null {
  if (
    env["MEALDECK_UBER_DIRECT_AUTO_DISPATCH_ENABLED"] !== "true" ||
    env["MEALDECK_UBER_DIRECT_AUTO_DISPATCH_APPROVAL"] !== "signed-off" ||
    env["MEALDECK_UBER_DIRECT_ALL_IN_PRICE_APPROVAL"] !== "signed-off" ||
    !courierBookingProviderEnabled(env, "uber_direct")
  ) return null;
  const raw = env["MEALDECK_UBER_DIRECT_AUTO_DISPATCH_MAX_PENCE"];
  if (!raw || !/^(0|[1-9][0-9]{0,5})$/.test(raw)) return null;
  const cap = Number(raw);
  return cap <= 100_000 ? cap : null;
}
