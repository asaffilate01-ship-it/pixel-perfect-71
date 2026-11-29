import { CheckoutProblem } from "./mealdeck-checkout-selection";
import {
  marketplaceHistoryInputSchema,
  marketplaceHistoryMatchesRequest,
  marketplaceHistoryResultSchema,
} from "./mealdeck-marketplace-history";
import {
  createPaymentClients,
  PAYMENT_NO_STORE,
  readPaymentInput,
  requirePaymentOrigin,
  verifiedPaymentUser,
} from "./mealdeck-payment-server-core";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

const unavailable = () =>
  new CheckoutProblem(
    "marketplace_history_unavailable",
    "Saved marketplace history is unavailable for this kitchen. Search again or check the merchant app.",
    503,
  );

/** Saved database records only: no provider calls, mutations, claims or retries. */
export async function handleMarketplaceHistoryRequest(
  request: Request,
  env: MealDeckRuntimeEnv,
  dependencies: { fetch?: typeof fetch; clock?: () => number } = {},
): Promise<Response> {
  const snapshot = Object.freeze({ ...env });
  const clock = dependencies.clock ?? Date.now;
  try {
    if (request.method !== "POST")
      return Response.json(
        { error: "method_not_allowed", message: "Use a history search request." },
        { status: 405, headers: { ...PAYMENT_NO_STORE, Allow: "POST" } },
      );
    requirePaymentOrigin(request);
    const parsed = marketplaceHistoryInputSchema.safeParse(await readPaymentInput(request, 4_096));
    if (!parsed.success)
      throw new CheckoutProblem(
        "invalid_history_request",
        "Check the marketplace, history view and exact order reference.",
        400,
      );
    const input = parsed.data;
    if (
      input.action === "list" &&
      input.cursor &&
      Date.parse(input.cursor.receivedAt) > clock() + 5_000
    )
      throw new CheckoutProblem("invalid_history_request", "Restart the history search.", 400);
    const clients = createPaymentClients(snapshot, dependencies.fetch ?? fetch);
    if (!clients) throw unavailable();
    const tenantId = clients.config.tenantId,
      locationId = clients.config.locationId;
    if (input.tenantId !== tenantId || input.locationId !== locationId)
      throw new CheckoutProblem(
        "not_permitted",
        "Your staff account cannot read this kitchen’s history.",
        403,
      );
    const actor = await verifiedPaymentUser(request, clients.publicClient, true);
    const { data, error } = await clients.service.rpc("mealdeck_marketplace_history", {
      p_actor: actor,
      p_tenant: tenantId,
      p_location: locationId,
      p_action: input.action,
      p_platform: input.action === "list" ? input.platform : null,
      p_view: input.action === "list" ? input.view : null,
      p_reference: input.action === "list" ? input.reference : null,
      p_cursor: input.action === "list" ? input.cursor : null,
      p_order: input.action === "detail" ? input.orderId : null,
    });
    if (error) {
      if (error.code === "42501")
        throw new CheckoutProblem(
          "not_permitted",
          "Your current staff role cannot read this kitchen’s history.",
          403,
        );
      if (["42883", "PGRST202"].includes(error.code))
        throw new CheckoutProblem(
          "marketplace_history_setup",
          "Saved marketplace history needs setup for this kitchen. The active feed remains available.",
          503,
        );
      if (error.message === "mealdeck_marketplace_history_order_unavailable")
        throw new CheckoutProblem(
          "marketplace_history_order_unavailable",
          "This saved order is unavailable in this kitchen. Search again.",
          404,
        );
      if (error.message === "mealdeck_marketplace_history_invalid_request")
        throw new CheckoutProblem(
          "invalid_history_request",
          "Restart the history search with a current reference and filter.",
          400,
        );
      throw unavailable();
    }
    const result = marketplaceHistoryResultSchema.safeParse(data);
    if (!result.success || !marketplaceHistoryMatchesRequest(input, result.data, clock()))
      throw unavailable();
    return Response.json(result.data, { headers: PAYMENT_NO_STORE });
  } catch (error) {
    const problem = error instanceof CheckoutProblem ? error : unavailable();
    return Response.json(
      {
        error: problem.code,
        message:
          problem.code === "mfa_required"
            ? "Complete your staff account’s two-step verification before reading saved orders."
            : problem.message,
      },
      { status: problem.status, headers: PAYMENT_NO_STORE },
    );
  }
}
