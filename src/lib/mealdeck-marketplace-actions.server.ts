import { z } from "zod";
import { CheckoutProblem } from "./mealdeck-checkout-selection";
import {
  marketplaceActionInputSchema,
  marketplaceActionResultSchema,
  marketplaceNativeActionsSchema,
  type MarketplaceActionInput,
} from "./mealdeck-marketplace-actions";
import { marketplaceRemoteStateSchema } from "./mealdeck-marketplace-protocol";
import { marketplaceProviderConfigForConnector } from "./mealdeck-marketplace-ingest.server";
import { readUberMarketplaceOrder } from "./mealdeck-marketplace-providers.server";
import {
  getDeliverooMarketplaceAccessToken,
  sendMarketplaceAcceptance,
  type MarketplaceTransportOutcome,
} from "./mealdeck-marketplace-native-api.server";
import {
  createPaymentClients,
  PAYMENT_NO_STORE,
  readPaymentInput,
  requirePaymentOrigin,
  verifiedPaymentUser,
  type PaymentClients,
} from "./mealdeck-payment-server-core";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

const plain = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value));
const contextSchema = z
  .strictObject({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    orderId: z.uuid(),
    connectorId: z.uuid(),
    platform: z.enum(["deliveroo", "uber_eats", "just_eat"]),
    externalStoreId: plain,
    externalOrderId: plain,
    serverTime: z.iso.datetime({ offset: true }),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    platformState: marketplaceRemoteStateSchema,
    nativeActions: marketplaceNativeActionsSchema,
    execute: z.boolean(),
    dispatchToken: z.uuid().nullable(),
    readbackToken: z.uuid().nullable(),
  })
  .refine((value) => value.execute === (value.dispatchToken !== null))
  .refine((value) => !value.execute || value.nativeActions.acceptance?.status === "sending");
type Context = z.infer<typeof contextSchema>;
const connectionsSchema = z
  .array(
    z.strictObject({
      connectorId: z.uuid(),
      platform: z.enum(["deliveroo", "uber_eats"]),
      externalStoreId: plain,
      credentialPrefix: z.string().regex(/^MEALDECK_MARKETPLACE_[A-Z][A-Z0-9_]{0,70}$/),
      enabled: z.boolean(),
      approval: z.enum(["unconfigured", "signed-off"]),
      environment: z.literal("production"),
      registration: z.enum(["deliveroo_tabletless", "uber_order_manager_standard"]),
    }),
  )
  .max(100)
  .refine((rows) => new Set(rows.map((row) => row.connectorId)).size === rows.length)
  .refine(
    (rows) =>
      new Set(rows.map((row) => row.platform + ":" + row.externalStoreId)).size === rows.length,
  );
const unavailable = () =>
  new CheckoutProblem(
    "marketplace_actions_unavailable",
    "Marketplace acceptance needs setup for this kitchen. Use the original merchant app.",
    503,
  );
const changed = () =>
  new CheckoutProblem(
    "marketplace_order_changed",
    "This marketplace order has changed or needs review. Refresh it before continuing.",
    409,
  );
const uncertain = () =>
  new CheckoutProblem(
    "marketplace_acceptance_uncertain",
    "The acceptance result is not confirmed. Refresh this order to check the existing attempt; do not accept it again.",
    503,
  );

function configured(env: MealDeckRuntimeEnv, context: Context, newAcceptance: boolean) {
  if (
    (newAcceptance && env["MEALDECK_MARKETPLACE_ACTIONS_ENABLED"] !== "true") ||
    env["MEALDECK_MARKETPLACE_ACTIONS_APPROVAL"] !== "signed-off"
  )
    throw unavailable();
  let value: unknown;
  try {
    value = JSON.parse(env["MEALDECK_MARKETPLACE_ACTION_CONNECTIONS"] ?? "");
  } catch {
    throw unavailable();
  }
  const rows = connectionsSchema.safeParse(value);
  if (!rows.success) throw unavailable();
  const connection = rows.data.find((row) => row.connectorId === context.connectorId);
  if (
    !connection ||
    (newAcceptance && !connection.enabled) ||
    connection.approval !== "signed-off" ||
    connection.platform !== context.platform ||
    connection.externalStoreId !== context.externalStoreId ||
    connection.registration !==
      (connection.platform === "deliveroo" ? "deliveroo_tabletless" : "uber_order_manager_standard")
  )
    throw unavailable();
  const ingestion = marketplaceProviderConfigForConnector(env, connection.connectorId, "order");
  if (
    !ingestion.enabled ||
    ingestion.approval !== "signed-off" ||
    ingestion.platform !== connection.platform ||
    ingestion.externalStoreId !== connection.externalStoreId
  )
    throw unavailable();
  const secret = (suffix: string) => env[connection.credentialPrefix + "_" + suffix] ?? "";
  if (connection.platform === "deliveroo") {
    if (ingestion.platform !== "deliveroo" || ingestion.webhookSecret.length < 16)
      throw unavailable();
    return {
      platform: "deliveroo" as const,
      clientId: secret("CLIENT_ID"),
      clientSecret: secret("CLIENT_SECRET"),
    };
  }
  if (
    ingestion.platform !== "uber_eats" ||
    ingestion.releaseMode !== "standard" ||
    ingestion.accessToken.length < 16 ||
    ingestion.accessToken !== secret("ACCESS_TOKEN") ||
    ingestion.clientSecret !== secret("CLIENT_SECRET")
  )
    throw unavailable();
  return { platform: "uber_eats" as const, accessToken: ingestion.accessToken };
}

async function context(
  clients: PaymentClients,
  actor: string,
  input: MarketplaceActionInput,
  action: "inspect" | "accept" | "refresh",
  expectedRevision: number,
  clock: () => number,
): Promise<Context> {
  const { data, error } = await clients.service.rpc("mealdeck_marketplace_native_action_begin", {
    p_actor: actor,
    p_tenant: input.tenantId,
    p_location: input.locationId,
    p_order: input.orderId,
    p_action: action,
    p_expected_revision: expectedRevision,
  });
  if (error) {
    if (error.code === "42501")
      throw new CheckoutProblem(
        "not_permitted",
        "Your staff role cannot update marketplace orders for this kitchen.",
        403,
      );
    if (/order_changed|accept_unavailable|order_unavailable/.test(error.message)) throw changed();
    throw unavailable();
  }
  const parsed = contextSchema.safeParse(data);
  if (
    !parsed.success ||
    parsed.data.tenantId !== input.tenantId ||
    parsed.data.locationId !== input.locationId ||
    parsed.data.orderId !== input.orderId ||
    Math.abs(Date.parse(parsed.data.serverTime) - clock()) > 30_000 ||
    (action !== "accept" && parsed.data.execute)
  )
    throw unavailable();
  return parsed.data;
}

async function readback(
  clients: PaymentClients,
  current: Context,
  accessToken: string,
  fetcher: typeof fetch,
  clock: () => number,
) {
  if (current.platform !== "uber_eats" || !current.readbackToken)
    throw new CheckoutProblem(
      "marketplace_refresh_pending",
      "A source check is already in progress. Refresh again in a moment.",
      429,
    );
  const event = await readUberMarketplaceOrder({
    externalStoreId: current.externalStoreId,
    externalOrderId: current.externalOrderId,
    accessToken,
    readbackId: current.readbackToken,
    now: clock(),
    fetcher,
    clock,
  });
  const { data, error } = await clients.service.rpc("mealdeck_marketplace_ingest_native_event", {
    p_tenant: current.tenantId,
    p_location: current.locationId,
    p_connector: current.connectorId,
    p_event: event,
  });
  const receipt = z
    .object({
      ok: z.literal(true),
      orderId: z.uuid().nullable(),
      held: z.boolean(),
      platformState: marketplaceRemoteStateSchema.nullable(),
      receivedAt: z.iso.datetime({ offset: true }),
    })
    .safeParse(data);
  if (
    error ||
    !receipt.success ||
    receipt.data.orderId !== current.orderId ||
    Math.abs(Date.parse(receipt.data.receivedAt) - clock()) > 60_000
  )
    throw uncertain();
}

async function recordTransport(
  clients: PaymentClients,
  current: Context,
  outcome: MarketplaceTransportOutcome,
) {
  const { error } = await clients.service.rpc("mealdeck_marketplace_native_action_result", {
    p_tenant: current.tenantId,
    p_location: current.locationId,
    p_order: current.orderId,
    p_command: current.nativeActions.acceptance!.command_id,
    p_dispatch_token: current.dispatchToken,
    p_outcome: outcome,
  });
  if (error) throw uncertain();
}

/** Staff acceptance is explicit. Source state and payment evidence stay within
 * the marketplace ledger; this endpoint has no direct order/receipt authority. */
export async function handleMarketplaceActionsRequest(
  request: Request,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<Response> {
  let claimStarted = false;
  try {
    if (request.method !== "POST")
      return Response.json(
        { error: "method_not_allowed" },
        { status: 405, headers: { ...PAYMENT_NO_STORE, Allow: "POST" } },
      );
    requirePaymentOrigin(request);
    const parsed = marketplaceActionInputSchema.safeParse(await readPaymentInput(request, 2048));
    if (!parsed.success)
      throw new CheckoutProblem(
        "invalid_request",
        "Choose a marketplace order and refresh its current details.",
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
        "This kitchen is not available for marketplace actions.",
        403,
      );
    const actor = await verifiedPaymentUser(request, clients.publicClient, true);
    let current = await context(clients, actor, input, "inspect", input.expectedRevision, clock);
    const boundContext = current;
    const nextContext = async (action: "inspect" | "accept" | "refresh", revision: number) => {
      const next = await context(clients, actor, input, action, revision, clock);
      if (next.execute) claimStarted = true;
      if (
        next.connectorId !== boundContext.connectorId ||
        next.platform !== boundContext.platform ||
        next.externalStoreId !== boundContext.externalStoreId ||
        next.externalOrderId !== boundContext.externalOrderId
      )
        throw claimStarted ? uncertain() : changed();
      return next;
    };
    const config = configured(
      env,
      current,
      input.action === "accept" && !current.nativeActions.acceptance,
    );
    if (input.action === "refresh" && !current.nativeActions.can_refresh) throw unavailable();
    if (
      input.action === "accept" &&
      !current.nativeActions.acceptance &&
      current.revision !== input.expectedRevision
    )
      throw changed();
    if (
      input.action === "accept" &&
      !current.nativeActions.acceptance &&
      !current.nativeActions.can_accept
    )
      throw changed();

    // Uber acceptance is preceded by a full current readback. A changed basket,
    // cash due, denial or source cancellation cannot be bypassed by a stale card.
    if (config.platform === "uber_eats") {
      current = await nextContext("refresh", current.revision);
      await readback(clients, current, config.accessToken, fetcher, clock);
      current = await nextContext("inspect", current.revision);
    }
    if (
      input.action === "accept" &&
      !current.nativeActions.acceptance &&
      current.platformState === "new"
    ) {
      if (!current.nativeActions.can_accept) throw changed();
      // Resolve credentials before claiming; an authentication outage creates no
      // ambiguous order mutation. Once claimed, execution is never retried.
      const accessToken =
        config.platform === "deliveroo"
          ? await getDeliverooMarketplaceAccessToken(config, fetcher, clock)
          : config.accessToken;
      current = await nextContext("accept", current.revision);
      if (current.execute) {
        claimStarted = true;
        const outcome = await sendMarketplaceAcceptance(
          config.platform,
          current.externalOrderId,
          accessToken,
          fetcher,
        );
        await recordTransport(clients, current, outcome);
        if (config.platform === "uber_eats")
          await readback(clients, current, accessToken, fetcher, clock);
      }
    }
    // Deliveroo reconciliation reads the authenticated events already persisted
    // by its webhook. It does not claim to have polled a new provider snapshot.
    current = await nextContext("inspect", current.revision);
    const result = marketplaceActionResultSchema.parse({
      version: 1,
      tenantId: input.tenantId,
      locationId: input.locationId,
      orderId: input.orderId,
      checkedAt: current.serverTime,
      revision: current.revision,
      platformState: current.platformState,
      nativeActions: current.nativeActions,
    });
    return Response.json(result, { headers: PAYMENT_NO_STORE });
  } catch (error) {
    const failure =
      error instanceof CheckoutProblem ? error : claimStarted ? uncertain() : unavailable();
    return Response.json(
      { error: failure.code, message: failure.message },
      { status: failure.status, headers: PAYMENT_NO_STORE },
    );
  }
}
