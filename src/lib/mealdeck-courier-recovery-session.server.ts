import { CheckoutProblem } from "./mealdeck-checkout-selection";
import type { ExternalCourierProvider } from "./mealdeck-courier-booking";
import type {
  JustEatGoBookingConfig,
  UberDirectBookingConfig,
} from "./mealdeck-courier-booking-providers.server";
import {
  getJustEatGoAccessToken,
  getUberDirectAccessToken,
} from "./mealdeck-courier-quotes.server";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

export type CourierRecoveryAccount = {
  provider: ExternalCourierProvider;
  account: string;
  live: boolean;
};

export class CourierRecoverySessionError extends CheckoutProblem {
  constructor(public readonly problem: "configuration_changed" | "provider_unavailable") {
    super(
      "courier_recovery_required",
      problem === "configuration_changed"
        ? "The original courier account needs attention before its delivery can be checked."
        : "The courier account could not be reached. Check the original booking again shortly.",
      409,
    );
  }
}

function unavailable(
  problem: "configuration_changed" | "provider_unavailable" = "configuration_changed",
): never {
  throw new CourierRecoverySessionError(problem);
}

/** Recover only the original account and environment. New-booking switches and
 * current quote policies do not withdraw access to an already submitted job. */
export async function readCourierRecoverySession(
  record: CourierRecoveryAccount,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch,
): Promise<
  | { provider: "uber_direct"; config: UberDirectBookingConfig }
  | { provider: "just_eat_go"; config: JustEatGoBookingConfig }
> {
  if (!record.live) return unavailable();
  if (record.provider === "uber_direct") {
    if (
      env["MEALDECK_UBER_DIRECT_APPROVAL"] !== "signed-off" ||
      env["MEALDECK_UBER_DIRECT_CUSTOMER_ID"] !== record.account ||
      !env["MEALDECK_UBER_DIRECT_CLIENT_ID"] ||
      !env["MEALDECK_UBER_DIRECT_CLIENT_SECRET"]
    )
      return unavailable();
    const accessToken = await getUberDirectAccessToken(
      {
        clientId: env["MEALDECK_UBER_DIRECT_CLIENT_ID"]!,
        clientSecret: env["MEALDECK_UBER_DIRECT_CLIENT_SECRET"]!,
      },
      fetcher,
    );
    if (!accessToken) return unavailable("provider_unavailable");
    return {
      provider: "uber_direct",
      config: {
        accessToken,
        customerId: record.account,
        environment: "production",
        priceBasis: "all_in",
      },
    };
  }
  if (
    env["MEALDECK_JUST_EAT_GO_APPROVAL"] !== "signed-off" ||
    env["MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID"] !== record.account ||
    env["MEALDECK_JUST_EAT_GO_ENVIRONMENT"] !== "production" ||
    env["MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY"] !== "GBP" ||
    !env["MEALDECK_JUST_EAT_GO_CLIENT_ID"] ||
    !env["MEALDECK_JUST_EAT_GO_CLIENT_SECRET"] ||
    !env["MEALDECK_JUST_EAT_GO_USER_AGENT"]
  )
    return unavailable();
  const userAgent = env["MEALDECK_JUST_EAT_GO_USER_AGENT"]!;
  const accessToken = await getJustEatGoAccessToken(
    {
      clientId: env["MEALDECK_JUST_EAT_GO_CLIENT_ID"]!,
      clientSecret: env["MEALDECK_JUST_EAT_GO_CLIENT_SECRET"]!,
      environment: "production",
      userAgent,
    },
    fetcher,
  );
  if (!accessToken) return unavailable("provider_unavailable");
  return {
    provider: "just_eat_go",
    config: {
      accessToken,
      collectPointId: record.account,
      environment: "production",
      userAgent,
      accountCurrency: "GBP",
      priceBasis: "all_in",
    },
  };
}
