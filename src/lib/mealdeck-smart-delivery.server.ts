import { createHash } from "node:crypto";
import { z } from "zod";
import { CheckoutProblem } from "./mealdeck-checkout-selection";
import { COURIER_PROVIDERS, type CourierProvider } from "./mealdeck-courier-orchestration";
import {
  getJustEatGoAccessToken,
  getUberDirectAccessToken,
  quoteJustEatGo,
  quoteUberDirect,
  type CourierAddress,
  type CourierProviderQuoteRequest,
  type UberDirectQuoteConfig,
  type JustEatGoQuoteConfig,
} from "./mealdeck-courier-quotes.server";
import {
  evaluateSmartDelivery,
  type SmartCourierCandidate,
  type SmartCourierQuote,
  type SmartDeliveryOrder,
} from "./mealdeck-smart-delivery";
import { smartDeliveryReviewSchema } from "./mealdeck-smart-delivery-review";
import { EXTERNAL_COURIER_PROVIDERS } from "./mealdeck-courier-booking";
import { courierBookingProviderEnabled } from "./mealdeck-courier-booking-config.server";
import { parseOwnDriverAddress } from "./mealdeck-own-driver-delivery";
import {
  createPaymentClients,
  PAYMENT_NO_STORE,
  readPaymentInput,
  requirePaymentOrigin,
  verifiedPaymentUser,
  type PaymentClients,
} from "./mealdeck-payment-server-core";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

const scopeInput = z.strictObject({ tenantId: z.uuid(), locationId: z.uuid(), orderId: z.uuid() });
const timestamp = z.iso.datetime({ offset: true });
const plain = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
const addressSchema = z
  .strictObject({
    name: plain(100),
    addressLines: z.array(plain(200)).min(1).max(3),
    city: plain(50),
    postalCode: plain(15),
    country: z.literal("GB"),
    phoneNumber: z.string().regex(/^\+[1-9]\d{7,14}$/),
    emailAddress: z.email().optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  })
  .refine((address) => (address.latitude === undefined) === (address.longitude === undefined));
const configSchema = z.strictObject({
  policy: z.strictObject({
    maximumCostPence: z.number().int().min(0).max(100_000),
    maximumPickupMinutes: z.number().int().min(1).max(60),
    maximumDeliveryMinutes: z.number().int().min(1).max(60),
    maximumQuoteAgeSeconds: z.number().int().min(1).max(300),
    minQuoteValiditySeconds: z.number().int().min(1).max(300),
  }),
  pickup: addressSchema,
  deliveryCity: plain(50),
  preparationMinutes: z.number().int().min(5).max(60),
  ownFleet: z
    .strictObject({
      approval: z.literal("signed-off"),
      baseCostPence: z.number().int().min(0).max(100_000),
      perKilometrePence: z.number().int().min(0).max(100_000),
      pickupMinutes: z.number().int().min(0).max(60),
      travelMinutesPerKilometre: z.number().min(0.1).max(60),
      drivers: z
        .array(
          z.strictObject({
            driverId: z.uuid(),
            capacityBags: z.number().int().min(1).max(100),
          }),
        )
        .max(300)
        .refine(
          (drivers) => new Set(drivers.map((driver) => driver.driverId)).size === drivers.length,
        ),
    })
    .nullable(),
});
const contextSchema = z
  .strictObject({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    orderId: z.uuid(),
    serverTime: timestamp,
    deadlineAt: timestamp,
    address: z.unknown(),
    distanceMetres: z.number().int().min(0).max(100_000),
    requiredBagCapacity: z.number().int().min(1).max(100),
    customerName: plain(200),
    customerPhone: plain(40),
    customerEmail: z.string().nullable(),
    drivers: z
      .array(
        z.strictObject({
          driverId: z.uuid(),
          approved: z.boolean(),
          onShift: z.boolean(),
          activeJobs: z.number().int().min(0).max(1000),
          observedAt: timestamp,
        }),
      )
      .max(300),
    providers: z
      .array(z.strictObject({ provider: z.enum(COURIER_PROVIDERS), enabled: z.boolean() }))
      .length(5),
  })
  .refine((value) => new Set(value.providers.map((p) => p.provider)).size === 5)
  .refine((value) => new Set(value.drivers.map((d) => d.driverId)).size === value.drivers.length);
export type SmartDeliveryContext = z.infer<typeof contextSchema>;
type Context = SmartDeliveryContext;

const unavailable = () =>
  new CheckoutProblem(
    "delivery_comparison_unavailable",
    "Courier comparison needs setup for this kitchen. Existing driver dispatch remains available.",
    503,
  );
const changed = () =>
  new CheckoutProblem(
    "delivery_order_changed",
    "This order or its delivery assignment has changed. Refresh dispatch before comparing again.",
    409,
  );

async function readContext(
  clients: PaymentClients,
  actor: string,
  orderId: string,
  now: number,
): Promise<Context> {
  const { data, error } = await clients.service.rpc("mealdeck_smart_delivery_context", {
    p_actor: actor,
    p_tenant: clients.config.tenantId,
    p_location: clients.config.locationId,
    p_order: orderId,
  });
  if (error) {
    if (error.code === "42501")
      throw new CheckoutProblem(
        "not_permitted",
        "Your staff role cannot compare couriers for this kitchen.",
        403,
      );
    if (/order_not_ready|booking_exists/.test(error.message)) throw changed();
    throw unavailable();
  }
  const parsed = contextSchema.safeParse(data);
  if (
    !parsed.success ||
    parsed.data.tenantId !== clients.config.tenantId ||
    parsed.data.locationId !== clients.config.locationId ||
    parsed.data.orderId !== orderId ||
    Math.abs(Date.parse(parsed.data.serverTime) - now) > 30_000
  )
    throw unavailable();
  return parsed.data;
}

export function smartDeliveryPrivateRequest(
  context: Pick<
    Context,
    | "tenantId"
    | "locationId"
    | "orderId"
    | "address"
    | "customerName"
    | "customerPhone"
    | "customerEmail"
    | "requiredBagCapacity"
    | "distanceMetres"
  >,
  configuration: z.infer<typeof configSchema>,
  requestedAt: string,
): CourierProviderQuoteRequest {
  const address = parseOwnDriverAddress(context.address);
  if (!address) throw changed();
  const dropoff: CourierAddress = {
    name: context.customerName,
    addressLines: [address.doorNumber + " " + address.roadName, address.addressLine2].filter(
      Boolean,
    ),
    city: configuration.deliveryCity,
    postalCode: address.postcode,
    country: "GB",
    phoneNumber: context.customerPhone,
    ...(context.customerEmail && z.email().safeParse(context.customerEmail).success
      ? { emailAddress: context.customerEmail }
      : {}),
  };
  const addressFingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        tenantId: context.tenantId,
        locationId: context.locationId,
        orderId: context.orderId,
        pickup: configuration.pickup,
        dropoff,
        preparationMinutes: configuration.preparationMinutes,
      }),
    )
    .digest("hex");
  const order: SmartDeliveryOrder = {
    tenantId: context.tenantId,
    locationId: context.locationId,
    orderId: context.orderId,
    source: "mealdeck",
    fulfilment: "delivery",
    deliveryResponsibility: "mealdeck",
    currency: "GBP",
    paymentVerified: true,
    accepted: true,
    allItemsReady: true,
    packingConfirmed: true,
    cancelled: false,
    bookingState: "none",
    addressFingerprint,
    requiredBagCapacity: context.requiredBagCapacity,
    deliveryDistanceMetres: context.distanceMetres,
  };
  return {
    order,
    requestedAt,
    pickup: configuration.pickup,
    dropoff,
    preparationMinutes: configuration.preparationMinutes,
  };
}

function ownQuote(
  request: CourierProviderQuoteRequest,
  context: Context,
  config: z.infer<typeof configSchema>["ownFleet"],
): SmartCourierQuote | null {
  if (!config) return null;
  const driver = context.drivers.find(
    (d) =>
      d.approved &&
      d.onShift &&
      d.activeJobs === 0 &&
      config.drivers.some(
        (c) => c.driverId === d.driverId && c.capacityBags >= context.requiredBagCapacity,
      ),
  );
  const capacity = config.drivers.find((c) => c.driverId === driver?.driverId);
  if (!driver || !capacity) return null;
  return {
    provider: "own_fleet",
    quoteId:
      "own_" +
      createHash("sha256")
        .update(request.order.addressFingerprint + driver.driverId + request.requestedAt)
        .digest("hex")
        .slice(0, 40),
    currency: "GBP",
    serviceable: context.distanceMetres <= 4828,
    amountPence:
      config.baseCostPence + Math.ceil((context.distanceMetres * config.perKilometrePence) / 1000),
    estimatedMinutes: Math.max(
      1,
      config.pickupMinutes +
        Math.ceil((context.distanceMetres * config.travelMinutesPerKilometre) / 1000),
    ),
    pickupMinutes: config.pickupMinutes,
    priceBasis: "all_in",
    quotedAt: request.requestedAt,
    expiresAt: new Date(Date.parse(request.requestedAt) + 60_000).toISOString(),
    tenantId: context.tenantId,
    locationId: context.locationId,
    orderId: context.orderId,
    addressFingerprint: request.order.addressFingerprint,
    ownDriver: {
      ...driver,
      tenantId: context.tenantId,
      locationId: context.locationId,
      capacityBags: capacity.capacityBags,
      capacityJobs: 1,
    },
  };
}

export function readSmartDeliveryConfiguration(env: MealDeckRuntimeEnv) {
  if (
    env["MEALDECK_SMART_DELIVERY_ENABLED"] !== "true" ||
    env["MEALDECK_SMART_DELIVERY_APPROVAL"] !== "signed-off"
  )
    throw unavailable();
  let rawConfig: unknown;
  try {
    rawConfig = JSON.parse(env["MEALDECK_SMART_DELIVERY_CONFIG"] ?? "");
  } catch {
    throw unavailable();
  }
  const parsed = configSchema.safeParse(rawConfig);
  if (!parsed.success) throw unavailable();
  return parsed.data;
}

/** Private, fresh comparison reused by the explicit booking endpoint. Tokens and
 * immutable order details must never be serialized into a browser response. */
function isLutonUberOnly(env: MealDeckRuntimeEnv, locationId: string) {
  const luton = env["MEALDECK_LUTON_LOCATION_ID"]?.trim().toLowerCase();
  return !!luton && locationId.toLowerCase() === luton &&
    env["MEALDECK_LUTON_WEBSITE_COURIER"] !== "multi_provider";
}

export async function compareSmartDeliveryOrder(
  clients: PaymentClients,
  actor: string,
  orderId: string,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
) {
  const config = readSmartDeliveryConfiguration(env);
  const initial = await readContext(clients, actor, orderId, clock());
  const requestedAt = new Date(clock()).toISOString();
  const quoteRequest = smartDeliveryPrivateRequest(initial, config, requestedAt);
  const policy = {
    ...config.policy,
    maximumDeliveryMinutes: Math.min(
      config.policy.maximumDeliveryMinutes,
      Math.floor((Date.parse(initial.deadlineAt) - clock()) / 60_000),
    ),
  };
  if (policy.maximumDeliveryMinutes < 1) throw changed();
  const lutonUberOnly = isLutonUberOnly(env, initial.locationId);
  const providerEnabled = (provider: CourierProvider) =>
    (!lutonUberOnly || provider === "uber_direct") &&
    initial.providers.find((p) => p.provider === provider)?.enabled === true;
  const uberConnected =
    env["MEALDECK_UBER_DIRECT_APPROVAL"] === "signed-off" &&
    !!env["MEALDECK_UBER_DIRECT_CLIENT_ID"] &&
    !!env["MEALDECK_UBER_DIRECT_CLIENT_SECRET"] &&
    !!env["MEALDECK_UBER_DIRECT_CUSTOMER_ID"];
  const jetConnected =
    env["MEALDECK_JUST_EAT_GO_APPROVAL"] === "signed-off" &&
    !!env["MEALDECK_JUST_EAT_GO_CLIENT_ID"] &&
    !!env["MEALDECK_JUST_EAT_GO_CLIENT_SECRET"] &&
    !!env["MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID"] &&
    !!env["MEALDECK_JUST_EAT_GO_USER_AGENT"] &&
    env["MEALDECK_JUST_EAT_GO_ENVIRONMENT"] === "production" &&
    env["MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY"] === "GBP";
  const sessions: { uber: UberDirectQuoteConfig | null; jet: JustEatGoQuoteConfig | null } = {
    uber: null,
    jet: null,
  };
  const [uber, jet] = await Promise.all([
    (async () => {
      if (!providerEnabled("uber_direct") || !uberConnected) return null;
      const accessToken = await getUberDirectAccessToken(
        {
          clientId: env["MEALDECK_UBER_DIRECT_CLIENT_ID"]!,
          clientSecret: env["MEALDECK_UBER_DIRECT_CLIENT_SECRET"]!,
        },
        fetcher,
      );
      sessions.uber = accessToken
        ? {
            accessToken,
            customerId: env["MEALDECK_UBER_DIRECT_CUSTOMER_ID"]!,
            priceBasis:
              env["MEALDECK_UBER_DIRECT_ALL_IN_PRICE_APPROVAL"] === "signed-off"
                ? "all_in"
                : "unverified",
          }
        : null;
      return sessions.uber ? quoteUberDirect(quoteRequest, sessions.uber, fetcher) : null;
    })(),
    (async () => {
      if (!providerEnabled("just_eat_go") || !jetConnected) return null;
      const environment = env["MEALDECK_JUST_EAT_GO_ENVIRONMENT"] as "sandbox" | "production";
      const accessToken = await getJustEatGoAccessToken(
        {
          clientId: env["MEALDECK_JUST_EAT_GO_CLIENT_ID"]!,
          clientSecret: env["MEALDECK_JUST_EAT_GO_CLIENT_SECRET"]!,
          environment,
          userAgent: env["MEALDECK_JUST_EAT_GO_USER_AGENT"]!,
        },
        fetcher,
      );
      sessions.jet = accessToken
        ? {
            accessToken,
            environment,
            userAgent: env["MEALDECK_JUST_EAT_GO_USER_AGENT"]!,
            collectPointId: env["MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID"]!,
            accountCurrency: "GBP",
            priceBasis:
              env["MEALDECK_JUST_EAT_GO_ALL_IN_PRICE_APPROVAL"] === "signed-off"
                ? "all_in"
                : "unverified",
          }
        : null;
      return sessions.jet ? quoteJustEatGo(quoteRequest, sessions.jet, fetcher) : null;
    })(),
  ]);
  const current = await readContext(clients, actor, orderId, clock());
  const currentRequest = smartDeliveryPrivateRequest(current, config, requestedAt);
  if (
    currentRequest.order.addressFingerprint !== quoteRequest.order.addressFingerprint ||
    current.requiredBagCapacity !== initial.requiredBagCapacity
  )
    throw changed();
  policy.maximumDeliveryMinutes = Math.min(
    policy.maximumDeliveryMinutes,
    Math.floor((Date.parse(current.deadlineAt) - clock()) / 60_000),
  );
  if (policy.maximumDeliveryMinutes < 1) throw changed();
  const candidates: SmartCourierCandidate[] = COURIER_PROVIDERS.filter(
    (provider) => !lutonUberOnly || provider === "uber_direct",
  ).map((provider) => ({
    provider,
    enabled: current.providers.find((p) => p.provider === provider)?.enabled === true,
    connected:
      provider === "own_fleet"
        ? config.ownFleet !== null
        : provider === "uber_direct"
          ? uberConnected
          : provider === "just_eat_go"
            ? jetConnected
            : false,
    quote:
      provider === "own_fleet"
        ? ownQuote(currentRequest, current, config.ownFleet)
        : provider === "uber_direct"
          ? uber
          : provider === "just_eat_go"
            ? jet
            : null,
  }));
  const checkedAt = new Date(clock()).toISOString();
  const decision = evaluateSmartDelivery(currentRequest.order, policy, candidates, checkedAt);
  return { context: current, quoteRequest: currentRequest, decision, checkedAt, sessions, policy };
}

/** Quotes only. No create-delivery endpoint, payment mutation or booking permission is exposed. */
export async function handleSmartDeliveryRequest(
  request: Request,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<Response> {
  try {
    if (request.method !== "POST")
      return Response.json(
        { error: "method_not_allowed" },
        { status: 405, headers: { ...PAYMENT_NO_STORE, Allow: "POST" } },
      );
    requirePaymentOrigin(request);
    const input = scopeInput.safeParse(await readPaymentInput(request, 2048));
    if (!input.success)
      throw new CheckoutProblem("invalid_request", "Choose a ready delivery order.", 400);
    const clients = createPaymentClients(env, fetcher);
    if (!clients) throw unavailable();
    if (
      input.data.tenantId !== clients.config.tenantId ||
      input.data.locationId !== clients.config.locationId
    )
      throw new CheckoutProblem(
        "not_permitted",
        "This kitchen is not available for courier comparison.",
        403,
      );
    const actor = await verifiedPaymentUser(request, clients.publicClient, true);
    const { decision, checkedAt } = await compareSmartDeliveryOrder(
      clients,
      actor,
      input.data.orderId,
      env,
      fetcher,
      clock,
    );
    const safeQuote = (quote: SmartCourierQuote) => ({
      provider: quote.provider,
      amountPence: quote.amountPence,
      pickupMinutes: quote.pickupMinutes,
      estimatedMinutes: quote.estimatedMinutes,
      expiresAt: quote.expiresAt,
    });
    const response = smartDeliveryReviewSchema.parse({
      ...input.data,
      checkedAt,
      status: decision.status,
      reason: decision.reason,
      selected: decision.selected ? safeQuote(decision.selected) : null,
      selectedDriverId: decision.selected?.ownDriver?.driverId ?? null,
      providers: decision.providers.map((row) => ({
        ...row,
        quote: row.eligible
          ? safeQuote(decision.ranked.find((q) => q.provider === row.provider)!)
          : null,
      })),
      booked: false,
      bookingProviders: EXTERNAL_COURIER_PROVIDERS.filter((provider) =>
        (!isLutonUberOnly(env, input.data.locationId) || provider === "uber_direct") &&
        courierBookingProviderEnabled(env, provider),
      ),
    });
    return Response.json(response, { headers: PAYMENT_NO_STORE });
  } catch (error) {
    const failure = error instanceof CheckoutProblem ? error : unavailable();
    return Response.json(
      { error: failure.code, message: failure.message },
      { status: failure.status, headers: PAYMENT_NO_STORE },
    );
  }
}
