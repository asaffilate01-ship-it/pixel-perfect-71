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
