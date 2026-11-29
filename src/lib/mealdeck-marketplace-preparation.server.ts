import { z } from "zod";
import { CheckoutProblem } from "./mealdeck-checkout-selection";
import {
  marketplacePreparationInputSchema,
  marketplacePreparationResultSchema,
  marketplacePreparationSchema,
  type MarketplacePreparationInput,
} from "./mealdeck-marketplace-preparation";
import { marketplaceRemoteStateSchema } from "./mealdeck-marketplace-protocol";
import { marketplaceProviderConfigForConnector } from "./mealdeck-marketplace-ingest.server";
import { assertMarketplaceProviderConfig } from "./mealdeck-marketplace-providers.server";
import { configuredMarketplaceActions } from "./mealdeck-marketplace-native-config.server";
import {
  getDeliverooMarketplaceAccessToken,
  type MarketplaceTransportOutcome,
} from "./mealdeck-marketplace-native-api.server";
import { sendDeliverooMarketplaceReady } from "./mealdeck-marketplace-ready-api.server";
import { operationalEvidenceFresh } from "./mealdeck-ops-evidence";
import {
  createPaymentClients,
  PAYMENT_NO_STORE,
  readPaymentInput,
  requirePaymentOrigin,
  verifiedPaymentUser,
  type PaymentClients,
} from "./mealdeck-payment-server-core";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

const timestamp = z.iso.datetime({ offset: true }).max(64);
const identity = z
  .string()
  .min(1)
  .max(400)
  .refine(
    (value) =>
      [...value].length <= 200 &&
      value.trim() === value &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value),
  );
const contextSchema = z
  .strictObject({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    orderId: z.uuid(),
    connectorId: z.uuid(),
    platform: z.enum(["deliveroo", "uber_eats", "just_eat"]),
    externalStoreId: identity,
    externalOrderId: identity,
    serverTime: timestamp,
    revision: z.number().int().positive().safe(),
    platformState: marketplaceRemoteStateSchema,
    preparation: marketplacePreparationSchema,
    execute: z.boolean(),
    dispatchToken: z.uuid().nullable(),
    occurredAt: timestamp.nullable(),
  })
  .refine((value) =>
    value.execute
      ? value.dispatchToken !== null &&
        value.occurredAt !== null &&
        value.platform === "deliveroo" &&
        ["accepted", "preparing"].includes(value.platformState) &&
        value.preparation.ready_signal?.status === "sending" &&
        value.preparation.ready_signal.requested_at === value.occurredAt
      : value.dispatchToken === null && value.occurredAt === null,
  )
  .refine(
    (value) =>
      !value.preparation.can_update ||
      ["accepted", "preparing", "ready"].includes(value.platformState),
  )
  .refine(
    (value) =>
      !value.preparation.can_send_ready ||
      (value.platform === "deliveroo" && ["accepted", "preparing"].includes(value.platformState)),
  );
type Context = z.infer<typeof contextSchema>;
type Action = "inspect" | "set_item_ready" | "set_packed" | "claim_ready";
const receiptSchema = z.strictObject({
  recorded: z.literal(true),
  commandId: z.uuid(),
  checkedAt: timestamp,
  preparationRevision: z.number().int().positive().safe(),
});

const unavailable = () =>
  new CheckoutProblem(
    "marketplace_preparation_unavailable",
    "Marketplace preparation needs verification for this kitchen. Use the original merchant app.",
    503,
  );
const changed = () =>
  new CheckoutProblem(
    "marketplace_preparation_changed",
    "This marketplace order or its preparation has changed. Refresh it before continuing.",
    409,
  );
const uncertain = () =>
  new CheckoutProblem(
    "marketplace_ready_uncertain",
    "The ready signal result could not be verified. Refresh the saved attempt and check Deliveroo before any further action.",
    503,
  );

function nativeIntakeConfigured(env: MealDeckRuntimeEnv, current: Context) {
  try {
    const config = marketplaceProviderConfigForConnector(env, current.connectorId, "order");
    assertMarketplaceProviderConfig(config);
    if (config.platform !== current.platform || config.externalStoreId !== current.externalStoreId)
      throw unavailable();
  } catch {
    throw unavailable();
  }
}

function currentEvidence(value: Context) {
  const latest = Date.parse(value.serverTime) + 5_000;
  const preparation = value.preparation;
  return [
    ...preparation.item_states.map((item) => item.ready_at),
    preparation.packed_at,
    preparation.ready_signal?.requested_at,
    preparation.ready_signal?.acknowledged_at,
  ].every((at) => at == null || Date.parse(at) <= latest);
}

function sameHistory(prior: Context, next: Context) {
  const before = prior.preparation.ready_signal;
  const after = next.preparation.ready_signal;
  return (
    prior.connectorId === next.connectorId &&
    prior.platform === next.platform &&
    prior.externalStoreId === next.externalStoreId &&
    prior.externalOrderId === next.externalOrderId &&
    next.revision >= prior.revision &&
    (next.revision > prior.revision || next.platformState === prior.platformState) &&
    next.preparation.revision >= prior.preparation.revision &&
    prior.preparation.item_states.length === next.preparation.item_states.length &&
    prior.preparation.item_states.every(
      (item, index) =>
        item.external_line_id === next.preparation.item_states[index]?.external_line_id,
    ) &&
    (next.preparation.revision > prior.preparation.revision ||
      (prior.preparation.packed_at === next.preparation.packed_at &&
        prior.preparation.item_states.every(
          (item, index) => item.ready_at === next.preparation.item_states[index]?.ready_at,
        ) &&
        JSON.stringify(before) === JSON.stringify(after))) &&
    (!before ||
      (after !== null &&
        before.command_id === after.command_id &&
        before.requested_at === after.requested_at &&
        (before.status === "sending" ||
          (before.status === after.status &&
            before.acknowledged_at === after.acknowledged_at &&
            before.problem === after.problem))))
  );
}

async function begin(
  clients: PaymentClients,
  actor: string,
  input: MarketplacePreparationInput,
  action: Action,
  clock: () => number,
): Promise<Context> {
  const { data, error } = await clients.service
    .rpc("mealdeck_marketplace_preparation_begin", {
      p_actor: actor,
      p_tenant: input.tenantId,
      p_location: input.locationId,
      p_order: input.orderId,
      p_action: action,
      p_expected_revision: input.expectedRevision,
      p_expected_preparation_revision: input.expectedPreparationRevision,
      p_external_line_id:
        action === "set_item_ready" && input.action === "set_item_ready"
          ? input.externalLineId
          : null,
      p_value:
        action === "set_item_ready" && input.action === "set_item_ready"
          ? input.ready
          : action === "set_packed" && input.action === "set_packed"
            ? input.packed
            : null,
    })
    .abortSignal(AbortSignal.timeout(8_000));
  if (error) {
    if (error.code === "42501")
      throw new CheckoutProblem(
        "not_permitted",
        "Your staff role cannot update marketplace preparation for this kitchen.",
        403,
      );
    if (/changed|unavailable|not_ready|all_items_required|frozen|not_packed/.test(error.message))
      throw changed();
    throw unavailable();
  }
  const parsed = contextSchema.safeParse(data);
  if (
    !parsed.success ||
    parsed.data.tenantId !== input.tenantId ||
    parsed.data.locationId !== input.locationId ||
    parsed.data.orderId !== input.orderId ||
    !operationalEvidenceFresh(parsed.data.serverTime, clock(), 30_000) ||
    !currentEvidence(parsed.data) ||
    (action !== "claim_ready" && parsed.data.execute)
  )
    throw unavailable();
  return parsed.data;
}

async function recordTransport(
  clients: PaymentClients,
  current: Context,
  outcome: MarketplaceTransportOutcome,
  clock: () => number,
) {
  const command = current.preparation.ready_signal!;
  const { data, error } = await clients.service
    .rpc("mealdeck_marketplace_ready_result", {
      p_tenant: current.tenantId,
      p_location: current.locationId,
      p_order: current.orderId,
      p_command: command.command_id,
      p_dispatch_token: current.dispatchToken,
      p_outcome: outcome,
    })
    .abortSignal(AbortSignal.timeout(8_000));
  const receipt = receiptSchema.safeParse(data);
  if (
    error ||
    !receipt.success ||
    receipt.data.commandId !== command.command_id ||
    receipt.data.preparationRevision <= current.preparation.revision ||
    !operationalEvidenceFresh(receipt.data.checkedAt, clock(), 30_000)
  )
    throw uncertain();
  return receipt.data;
}

/** Explicit local preparation plus a separately commissioned Deliveroo signal.
 * No action here can accept an order or confer payment or handover authority. */
export async function handleMarketplacePreparationRequest(
  request: Request,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<Response> {
  let claimStarted = false;
  const snapshot = Object.freeze({ ...env });
  try {
    if (request.method !== "POST")
      return Response.json(
        { error: "method_not_allowed" },
        { status: 405, headers: { ...PAYMENT_NO_STORE, Allow: "POST" } },
      );
    requirePaymentOrigin(request);
    const clients = createPaymentClients(snapshot, fetcher);
    if (!clients) throw unavailable();
    const actor = await verifiedPaymentUser(request, clients.publicClient, true);
    if (
      request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !==
        "application/json" ||
      ![null, "identity"].includes(request.headers.get("Content-Encoding"))
    )
      throw new CheckoutProblem("invalid_request", "Use a JSON preparation request.", 415);
    const parsed = marketplacePreparationInputSchema.safeParse(
      await readPaymentInput(request, 2048),
    );
    if (!parsed.success)
      throw new CheckoutProblem(
        "invalid_request",
        "Choose an order and refresh its preparation.",
        400,
      );
    const input = parsed.data;
    if (
      input.tenantId !== clients.config.tenantId ||
      input.locationId !== clients.config.locationId
    )
      throw new CheckoutProblem(
        "not_permitted",
        "This kitchen is not available in your session.",
        403,
      );

    let current = await begin(clients, actor, input, "inspect", clock);
    const nextContext = async (action: Action) => {
      // A lost claim reply must never invite another send. The durable ledger
      // owns recovery even when this request never received an execution token.
      if (action === "claim_ready") claimStarted = true;
      const next = await begin(clients, actor, input, action, clock);
      if (!sameHistory(current, next)) throw claimStarted ? uncertain() : changed();
      current = next;
      return next;
    };
    const publicResult = () => {
      if (
        current.revision < input.expectedRevision ||
        current.preparation.revision < input.expectedPreparationRevision
      )
        throw claimStarted ? uncertain() : changed();
      return Response.json(
        marketplacePreparationResultSchema.parse({
          version: 1,
          tenantId: input.tenantId,
          locationId: input.locationId,
          orderId: input.orderId,
          checkedAt: current.serverTime,
          revision: current.revision,
          platformState: current.platformState,
          preparation: current.preparation,
        }),
        { headers: PAYMENT_NO_STORE },
      );
    };
    // Recover saved history without credentials or any new-mutation switches.
    if (input.action === "send_ready" && current.preparation.ready_signal) return publicResult();
    if (
      snapshot["MEALDECK_MARKETPLACE_PREPARATION_ENABLED"] !== "true" ||
      snapshot["MEALDECK_MARKETPLACE_PREPARATION_APPROVAL"] !== "signed-off"
    )
      throw unavailable();
    nativeIntakeConfigured(snapshot, current);
    if (
      current.revision !== input.expectedRevision ||
      current.preparation.revision !== input.expectedPreparationRevision ||
      !current.preparation.can_update
    )
      throw changed();

    if (input.action !== "send_ready") {
      if (
        input.action === "set_item_ready" &&
        !current.preparation.item_states.some(
          (item) => item.external_line_id === input.externalLineId,
        )
      )
        throw changed();
      const updated = await nextContext(input.action);
      if (
        input.action === "set_item_ready"
          ? (updated.preparation.item_states.find(
              (item) => item.external_line_id === input.externalLineId,
            )?.ready_at !==
              null) !==
            input.ready
          : (updated.preparation.packed_at !== null) !== input.packed
      )
        throw unavailable();
      await nextContext("inspect");
      return publicResult();
    }
    if (
      snapshot["MEALDECK_MARKETPLACE_READY_ENABLED"] !== "true" ||
      snapshot["MEALDECK_MARKETPLACE_READY_APPROVAL"] !== "signed-off" ||
      current.platform !== "deliveroo" ||
      !/^gb:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        current.externalOrderId,
      )
    )
      throw unavailable();
    if (!current.preparation.can_send_ready) throw changed();
    let config;
    try {
      config = configuredMarketplaceActions(snapshot, current, false);
    } catch {
      throw unavailable();
    }
    if (config.platform !== "deliveroo") throw unavailable();
    const accessToken = await getDeliverooMarketplaceAccessToken(config, fetcher, clock);
    const claim = await nextContext("claim_ready");
    if (!claim.execute) {
      if (!claim.preparation.ready_signal) throw uncertain();
      return publicResult();
    }
    const outcome = await sendDeliverooMarketplaceReady(
      claim.externalOrderId,
      accessToken,
      claim.occurredAt!,
      fetcher,
      clock,
    );
    const receipt = await recordTransport(clients, claim, outcome, clock);
    await nextContext("inspect");
    const signal = current.preparation.ready_signal;
    if (
      current.preparation.revision < receipt.preparationRevision ||
      !signal ||
      (outcome === "acknowledged"
        ? signal.status !== "acknowledged" || signal.problem !== null
        : signal.status !== "needs_checking" ||
          signal.problem !== (outcome === "rejected" ? "provider_rejected" : "dispatch_uncertain"))
    )
      throw uncertain();
    return publicResult();
  } catch (error) {
    const failure =
      claimStarted &&
      !(
        error instanceof CheckoutProblem &&
        ["not_permitted", "marketplace_preparation_changed"].includes(error.code)
      )
        ? uncertain()
        : error instanceof CheckoutProblem
          ? error
          : unavailable();
    return Response.json(
      { error: failure.code, message: failure.message },
      { status: failure.status, headers: PAYMENT_NO_STORE },
    );
  }
}
