import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CheckoutProblem } from "./mealdeck-checkout-selection";
import {
  courierBookingResponseSchema,
  courierBookingSummarySchema,
  EXTERNAL_COURIER_PROVIDERS,
} from "./mealdeck-courier-booking";
import { courierBookingProviderEnabled } from "./mealdeck-courier-booking-config.server";
import {
  buildJustEatGoDeliveryRequest,
  buildUberDirectDeliveryRequest,
  createJustEatGoDelivery,
  createUberDirectDelivery,
  lookupJustEatGoDelivery,
  lookupUberDirectDelivery,
  type CourierBookingReference,
  type CourierBookingProviderResult,
  type JustEatGoBookingConfig,
  type UberDirectBookingConfig,
} from "./mealdeck-courier-booking-providers.server";
import {
  getJustEatGoAccessToken,
  getUberDirectAccessToken,
} from "./mealdeck-courier-quotes.server";
import {
  compareSmartDeliveryOrder,
  readSmartDeliveryConfiguration,
  smartDeliveryPrivateRequest,
} from "./mealdeck-smart-delivery.server";
import {
  createPaymentClients,
  PAYMENT_NO_STORE,
  readPaymentInput,
  requirePaymentOrigin,
  verifiedPaymentUser,
  type PaymentClients,
} from "./mealdeck-payment-server-core";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

const timestamp = z.iso.datetime({ offset: true });
const scopeSchema = z.strictObject({ tenantId: z.uuid(), locationId: z.uuid(), orderId: z.uuid() });
const bookingInputSchema = scopeSchema.extend({
  provider: z.enum(EXTERNAL_COURIER_PROVIDERS),
  maxAmountPence: z.number().int().min(0).max(100_000),
  // Only the explicit "Finish saved booking" action can claim an earlier prepared attempt.
  attemptId: z.uuid().optional(),
});
const recoveryInputSchema = scopeSchema.extend({
  providerBookingId: z
    .string()
    .regex(/^del_[A-Za-z0-9_-]{1,100}$/)
    .optional(),
});
const frozenQuoteSchema = z.strictObject({
  quoteId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  quotedAt: timestamp,
  expiresAt: timestamp,
  amountPence: z.number().int().min(0).max(100_000),
  currency: z.literal("GBP"),
  priceBasis: z.literal("all_in"),
  pickupMinutes: z.number().int().min(0).max(360),
  estimatedMinutes: z.number().int().min(1).max(360),
  addressFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});
const frozenContextSchema = z.strictObject({
  address: z.unknown(),
  distanceMetres: z.number().int().min(0).max(100_000),
  requiredBagCapacity: z.number().int().min(1).max(100),
  customerName: z.string().min(1).max(200),
  customerPhone: z.string().min(1).max(40),
  customerEmail: z.string().nullable(),
  deadlineAt: timestamp,
});
const storedBookingSchema = z
  .strictObject({
    booking: courierBookingSummarySchema,
    context: frozenContextSchema,
    quote: frozenQuoteSchema,
    request: z.record(z.string(), z.unknown()),
    account: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    live: z.boolean(),
    reference: z.string().regex(/^md_[0-9a-f]{32}$/),
    providerBookingId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .nullable(),
    created: z.boolean().optional(),
    submit: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.reference === value.booking.reference &&
      value.providerBookingId === value.booking.providerBookingId &&
      value.quote.amountPence === value.booking.amountPence,
  );
type StoredBooking = z.infer<typeof storedBookingSchema>;

const unavailable = () =>
  new CheckoutProblem(
    "courier_booking_unavailable",
    "Courier booking needs setup for this kitchen. Check the delivery bookings before using another dispatch workflow.",
    503,
  );
const recoveryRequired = () =>
  new CheckoutProblem(
    "courier_recovery_required",
    "This booking needs recovery. Refresh delivery bookings and check the original provider before requesting any other courier.",
    409,
  );
const changed = () =>
  new CheckoutProblem(
    "courier_quote_changed",
    "The order or lowest eligible quote has changed. Compare delivery options again before booking.",
    409,
  );

function binding(record: StoredBooking, suppliedId?: string): CourierBookingReference {
  return {
    attemptId: record.booking.attemptId,
    idempotencyKey: record.reference,
    vendorOrderId: record.reference,
    quoteId: record.quote.quoteId,
    providerBookingId: suppliedId ?? record.providerBookingId,
    amountPence: record.quote.amountPence,
  };
}

function databaseProblem(error: { code?: string; message?: string }): CheckoutProblem {
  if (error.code === "42501")
    return new CheckoutProblem(
      "not_permitted",
      "Your staff role cannot manage courier bookings for this kitchen.",
      403,
    );
  if (/conflict|booking_exists|attempt|recovery|handover/.test(error.message ?? ""))
    return recoveryRequired();
  if (
    /not_ready|context_changed|quote_expired|quote_invalid|provider_disabled|booking_disabled/.test(
      error.message ?? "",
    )
  )
    return changed();
  return unavailable();
}

async function rpcRecord(
  clients: PaymentClients,
  name: string,
  params: Record<string, unknown>,
  orderId: string,
  nullable = false,
): Promise<StoredBooking | null> {
  const { data, error } = await clients.service.rpc(name, params);
  if (error) throw databaseProblem(error);
  if (nullable && data === null) return null;
  const parsed = storedBookingSchema.safeParse(data);
  if (!parsed.success || parsed.data.booking.orderId !== orderId || !parsed.data.live)
    throw unavailable();
  return parsed.data;
}

function actorScope(clients: PaymentClients, actor: string, orderId: string) {
  return {
    p_actor: actor,
    p_tenant: clients.config.tenantId,
    p_location: clients.config.locationId,
    p_order: orderId,
  };
}

function safeResponse(clients: PaymentClients, record: StoredBooking, clock: () => number) {
  const response = courierBookingResponseSchema.parse({
    tenantId: clients.config.tenantId,
    locationId: clients.config.locationId,
    serverTime: new Date(clock()).toISOString(),
    booking: record.booking,
  });
  return Response.json(response, { headers: PAYMENT_NO_STORE });
}

/** Recovery is still available after the new-booking switches are turned off.
 * It requires the original account and environment; credentials are never read from the browser or ledger. */
async function providerSession(
  record: StoredBooking,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch,
): Promise<
  | { provider: "uber_direct"; config: UberDirectBookingConfig }
  | { provider: "just_eat_go"; config: JustEatGoBookingConfig }
> {
  if (!record.live) throw recoveryRequired();
  if (record.booking.provider === "uber_direct") {
    if (
      env["MEALDECK_UBER_DIRECT_APPROVAL"] !== "signed-off" ||
      env["MEALDECK_UBER_DIRECT_CUSTOMER_ID"] !== record.account ||
      !env["MEALDECK_UBER_DIRECT_CLIENT_ID"] ||
      !env["MEALDECK_UBER_DIRECT_CLIENT_SECRET"]
    )
      throw recoveryRequired();
    const accessToken = await getUberDirectAccessToken(
      {
        clientId: env["MEALDECK_UBER_DIRECT_CLIENT_ID"]!,
        clientSecret: env["MEALDECK_UBER_DIRECT_CLIENT_SECRET"]!,
      },
      fetcher,
    );
    if (!accessToken) throw recoveryRequired();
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
    throw recoveryRequired();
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
  if (!accessToken) throw recoveryRequired();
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

async function saveResult(
  clients: PaymentClients,
  actor: string,
  record: StoredBooking,
  result: CourierBookingProviderResult,
) {
  const saved = await rpcRecord(
    clients,
    "mealdeck_courier_booking_record",
    {
      ...actorScope(clients, actor, record.booking.orderId),
      p_attempt: record.booking.attemptId,
      p_expected_version: record.booking.version,
      p_account: record.account,
      p_live: record.live,
      p_result: result,
    },
    record.booking.orderId,
  );
  if (
    !saved ||
    saved.booking.attemptId !== record.booking.attemptId ||
    saved.reference !== record.reference ||
    saved.account !== record.account ||
    saved.quote.quoteId !== record.quote.quoteId
  )
    throw recoveryRequired();
  return saved;
}

function assertCurrentBookingPolicy(
  record: StoredBooking,
  clients: PaymentClients,
  env: MealDeckRuntimeEnv,
  clock: () => number,
) {
  if (!courierBookingProviderEnabled(env, record.booking.provider)) throw unavailable();
  const configuration = readSmartDeliveryConfiguration(env);
  const frozenRequest = smartDeliveryPrivateRequest(
    {
      ...record.context,
      tenantId: clients.config.tenantId,
      locationId: clients.config.locationId,
      orderId: record.booking.orderId,
    },
    configuration,
    record.quote.quotedAt,
  );
  const prefix =
    record.booking.provider === "uber_direct" ? "MEALDECK_UBER_DIRECT" : "MEALDECK_JUST_EAT_GO";
  const policy = configuration.policy;
  if (
    env[prefix + "_ALL_IN_PRICE_APPROVAL"] !== "signed-off" ||
    frozenRequest.order.addressFingerprint !== record.quote.addressFingerprint ||
    record.quote.amountPence > policy.maximumCostPence ||
    record.quote.pickupMinutes > policy.maximumPickupMinutes ||
    record.quote.estimatedMinutes >
      Math.min(
        policy.maximumDeliveryMinutes,
        Math.floor((Date.parse(record.context.deadlineAt) - clock()) / 60_000),
      ) ||
    clock() - Date.parse(record.quote.quotedAt) > policy.maximumQuoteAgeSeconds * 1000 ||
    Date.parse(record.quote.expiresAt) - clock() < policy.minQuoteValiditySeconds * 1000
  )
    throw changed();
}

async function submitSaved(
  clients: PaymentClients,
  actor: string,
  record: StoredBooking,
  session: Awaited<ReturnType<typeof providerSession>>,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch,
  clock: () => number,
) {
  assertCurrentBookingPolicy(record, clients, env, clock);
  const claimed = await rpcRecord(
    clients,
    "mealdeck_courier_booking_claim",
    {
      ...actorScope(clients, actor, record.booking.orderId),
      p_attempt: record.booking.attemptId,
    },
    record.booking.orderId,
  );
  if (
    !claimed ||
    claimed.booking.attemptId !== record.booking.attemptId ||
    claimed.account !== record.account ||
    claimed.reference !== record.reference ||
    claimed.quote.quoteId !== record.quote.quoteId ||
    claimed.booking.provider !== session.provider
  )
    throw recoveryRequired();
  if (claimed.submit !== true) return claimed;
  try {
    assertCurrentBookingPolicy(claimed, clients, env, clock);
  } catch {
    // No provider request has started. Preserve that local rejection on the already-claimed intent.
    return saveResult(clients, actor, claimed, {
      source: "create",
      outcome: "rejected",
      providerBookingId: null,
      providerStatus: "unknown",
      observedAt: new Date(clock()).toISOString(),
      reference: claimed.reference,
      quoteId: claimed.quote.quoteId,
      reason: "invalid_request",
    });
  }
  // The sole external mutation is after the durable claim. A timeout cannot reach this line again.
  const result =
    session.provider === "uber_direct"
      ? await createUberDirectDelivery(
          claimed.request,
          binding(claimed),
          session.config,
          fetcher,
          clock,
        )
      : await createJustEatGoDelivery(
          claimed.request,
          binding(claimed),
          session.config,
          fetcher,
          clock,
        );
  let saved = await saveResult(clients, actor, claimed, result);
  // JET acknowledges asynchronous processing. Verify that same request, without another POST.
  if (session.provider === "just_eat_go" && result.outcome !== "rejected") {
    const status = await lookupJustEatGoDelivery(binding(saved), session.config, fetcher, clock);
    saved = await saveResult(clients, actor, saved, status);
  }
  return saved;
}

function failureResponse(error: unknown) {
  const failure = error instanceof CheckoutProblem ? error : recoveryRequired();
  return Response.json(
    { error: failure.code, message: failure.message },
    { status: failure.status, headers: PAYMENT_NO_STORE },
  );
}

/** Explicit staff booking. Browser values are a provider/cost consent ceiling,
 * never proof of payment, delivery eligibility, quote identity or destination. */
export async function handleCourierBookingRequest(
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
    const parsed = bookingInputSchema.safeParse(await readPaymentInput(request, 2048));
    if (!parsed.success)
      throw new CheckoutProblem("invalid_request", "Choose a reviewed delivery option.", 400);
    const input = parsed.data;
    const clients = createPaymentClients(env, fetcher);
    if (!clients) throw unavailable();
    if (
      input.tenantId !== clients.config.tenantId ||
      input.locationId !== clients.config.locationId
    )
      throw new CheckoutProblem(
        "not_permitted",
        "This kitchen is not available for courier booking.",
        403,
      );
    const actor = await verifiedPaymentUser(request, clients.publicClient, true);
    const existing = await rpcRecord(
      clients,
      "mealdeck_courier_booking_get",
      actorScope(clients, actor, input.orderId),
      input.orderId,
      true,
    );
    if (existing) {
      if (!input.attemptId || existing.booking.state !== "prepared")
        return safeResponse(clients, existing, clock);
      if (
        input.attemptId !== existing.booking.attemptId ||
        input.provider !== existing.booking.provider ||
        existing.booking.amountPence > input.maxAmountPence
      )
        throw recoveryRequired();
      if (!courierBookingProviderEnabled(env, input.provider)) throw unavailable();
      const session = await providerSession(existing, env, fetcher);
      return safeResponse(
        clients,
        await submitSaved(clients, actor, existing, session, env, fetcher, clock),
        clock,
      );
    }
    if (input.attemptId) throw recoveryRequired();
    if (!courierBookingProviderEnabled(env, input.provider)) throw unavailable();
    const comparison = await compareSmartDeliveryOrder(
      clients,
      actor,
      input.orderId,
      env,
      fetcher,
      clock,
    );
    const quote = comparison.decision.selected;
    if (
      !quote ||
      quote.provider !== input.provider ||
      quote.amountPence > input.maxAmountPence ||
      quote.priceBasis !== "all_in"
    )
      throw changed();
    const attemptId = randomUUID(),
      reference = "md_" + attemptId.replaceAll("-", "");
    const providerReference: CourierBookingReference = {
      attemptId,
      idempotencyKey: reference,
      vendorOrderId: reference,
      quoteId: quote.quoteId,
      providerBookingId: null,
      amountPence: quote.amountPence,
    };
    const { context } = comparison;
    const expectedContext = {
      address: context.address,
      distanceMetres: context.distanceMetres,
      requiredBagCapacity: context.requiredBagCapacity,
      customerName: context.customerName,
      customerPhone: context.customerPhone,
      customerEmail: context.customerEmail,
      deadlineAt: context.deadlineAt,
    };
    const providerRequest =
      input.provider === "uber_direct"
        ? buildUberDirectDeliveryRequest(comparison.quoteRequest, quote, providerReference)
        : buildJustEatGoDeliveryRequest(comparison.quoteRequest, quote, providerReference);
    if (!providerRequest) throw unavailable();
    const session =
      input.provider === "uber_direct" && comparison.sessions.uber
        ? {
            provider: "uber_direct" as const,
            config: { ...comparison.sessions.uber, environment: "production" as const },
          }
        : input.provider === "just_eat_go" && comparison.sessions.jet
          ? { provider: "just_eat_go" as const, config: comparison.sessions.jet }
          : null;
    if (!session) throw unavailable();
    const account =
      session.provider === "uber_direct"
        ? session.config.customerId
        : session.config.collectPointId;
    const stored = await rpcRecord(
      clients,
      "mealdeck_courier_booking_prepare",
      {
        ...actorScope(clients, actor, input.orderId),
        p_attempt: attemptId,
        p_provider: input.provider,
        p_account: account,
        p_live: true,
        p_expected_context: expectedContext,
        p_quote: {
          quoteId: quote.quoteId,
          quotedAt: quote.quotedAt,
          expiresAt: quote.expiresAt,
          amountPence: quote.amountPence,
          currency: quote.currency,
          priceBasis: quote.priceBasis,
          pickupMinutes: quote.pickupMinutes,
          estimatedMinutes: quote.estimatedMinutes,
          addressFingerprint: quote.addressFingerprint,
        },
        p_request: providerRequest,
      },
      input.orderId,
    );
    if (!stored) throw recoveryRequired();
    if (stored.created !== true) return safeResponse(clients, stored, clock);
    if (
      stored.booking.attemptId !== attemptId ||
      stored.account !== account ||
      stored.reference !== reference
    )
      throw recoveryRequired();
    return safeResponse(
      clients,
      await submitSaved(clients, actor, stored, session, env, fetcher, clock),
      clock,
    );
  } catch (error) {
    return failureResponse(error);
  }
}

/** Readback only: a missing booking or provider error never authorizes another create request. */
export async function handleCourierRecoveryRequest(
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
    const parsed = recoveryInputSchema.safeParse(await readPaymentInput(request, 2048));
    if (!parsed.success)
      throw new CheckoutProblem(
        "invalid_request",
        "Choose the original delivery booking to check.",
        400,
      );
    const input = parsed.data,
      clients = createPaymentClients(env, fetcher);
    if (!clients) throw unavailable();
    if (
      input.tenantId !== clients.config.tenantId ||
      input.locationId !== clients.config.locationId
    )
      throw new CheckoutProblem(
        "not_permitted",
        "This kitchen is not available for courier recovery.",
        403,
      );
    const actor = await verifiedPaymentUser(request, clients.publicClient, true);
    const existing = await rpcRecord(
      clients,
      "mealdeck_courier_booking_get",
      actorScope(clients, actor, input.orderId),
      input.orderId,
      true,
    );
    if (!existing)
      throw new CheckoutProblem(
        "booking_not_found",
        "No saved courier booking was found for this order.",
        404,
      );
    if (
      input.providerBookingId &&
      (existing.booking.provider !== "uber_direct" ||
        (existing.providerBookingId !== null &&
          existing.providerBookingId !== input.providerBookingId))
    )
      throw recoveryRequired();
    if (existing.booking.state === "prepared" || existing.booking.state === "rejected")
      return safeResponse(clients, existing, clock);
    const session = await providerSession(existing, env, fetcher);
    const reference = binding(existing, input.providerBookingId);
    const result =
      session.provider === "uber_direct"
        ? await lookupUberDirectDelivery(reference, session.config, fetcher, clock)
        : await lookupJustEatGoDelivery(reference, session.config, fetcher, clock);
    return safeResponse(clients, await saveResult(clients, actor, existing, result), clock);
  } catch (error) {
    return failureResponse(error);
  }
}
