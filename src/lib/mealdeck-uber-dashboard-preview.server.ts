import { CheckoutProblem } from "./mealdeck-checkout-selection";
import {
  dashboardReceipt,
  dashboardRequest,
  type DashboardReceipt,
} from "./mealdeck-uber-dashboard-preview";
import {
  PAYMENT_NO_STORE,
  paymentObject,
  readPaymentInput,
  requirePaymentOrigin,
} from "./mealdeck-payment-server-core";
import { readMealDeckRuntimeConfig, type MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

const json = (body: object, status: number) =>
  Response.json(body, { status, headers: PAYMENT_NO_STORE });
const ambiguous = () =>
  json(
    {
      error: "check_original_claim",
      message:
        "The original dashboard claim was not confirmed. Read its saved status before doing anything in Uber.",
    },
    503,
  );
const forbidden = () =>
  json(
    {
      error: "not_permitted",
      message: "A scoped staff account and verified two-step session are required.",
    },
    403,
  );
const unavailable = () => json({ error: "dashboard_preview_unavailable" }, 404);

const rpcNames = {
  read: "mealdeck_ops_uber_dashboard_read",
  claim: "mealdeck_ops_uber_dashboard_claim",
  record: "mealdeck_ops_uber_dashboard_record",
} as const;
const knownConflicts = new Set([
  "mealdeck_uber_dashboard_disabled",
  "mealdeck_uber_dashboard_not_found",
  "mealdeck_uber_dashboard_not_ready",
  "mealdeck_uber_dashboard_stale",
  "mealdeck_uber_dashboard_invalid",
  "mealdeck_smart_delivery_order_not_ready",
  "mealdeck_smart_delivery_booking_exists",
]);

/** Review-only adapter: intentionally absent from all production routes and KDS components. */
export async function handleUberDashboardPreview(
  request: Request,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (
    env["MEALDECK_UBER_DASHBOARD_PREVIEW_ENABLED"] !== "true" ||
    env["MEALDECK_UBER_DASHBOARD_PREVIEW_APPROVAL"] !== "internal-review-only"
  )
    return unavailable();

  try {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    requirePaymentOrigin(request);
    const token = request.headers.get("Authorization") ?? "";
    if (!/^Bearer [A-Za-z0-9._~-]{20,8192}$/.test(token))
      return json({ error: "sign_in_required" }, 401);
    const parsed = dashboardRequest.safeParse(await readPaymentInput(request, 2048));
    if (!parsed.success) return json({ error: "invalid_dashboard_preview_request" }, 400);
    const input = parsed.data;
    const config = readMealDeckRuntimeConfig(env, "luton");
    if (!config) return unavailable();
    if (input.tenantId !== config.tenantId || input.locationId !== config.locationId)
      return forbidden();

    const scope = {
      p_tenant: config.tenantId,
      p_location: config.locationId,
      p_order: input.orderId,
    };
    const rpc = async (method: keyof typeof rpcNames, body: object): Promise<unknown> => {
      const response = await fetcher(config.url + "/rest/v1/rpc/" + rpcNames[method], {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        // The Data API validates the original signed actor; the RPC checks live
        // scoped permissions, verified enrollment and AAL2. No service key,
        // unchecked browser identity, payment, or provider operation is used.
        headers: {
          Authorization: token,
          apikey: config.anonKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(7000)]),
      });
      if ([401, 403].includes(response.status)) throw new CheckoutProblem("not_permitted", "", 403);
      const type = response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
      if (type !== "application/json" || !response.body) throw new Error("unexpected response");
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let result = "",
        count = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          count += part.value.length;
          if (count > 4096) throw new Error("oversized response");
          result += decoder.decode(part.value, { stream: true });
        }
        result += decoder.decode();
      } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
      }
      const value: unknown = JSON.parse(result);
      if (!response.ok) {
        const problem = paymentObject(value);
        if (problem["code"] === "42501") throw new CheckoutProblem("not_permitted", "", 403);
        if (typeof problem["message"] === "string" && knownConflicts.has(problem["message"]))
          throw new CheckoutProblem("claim_not_available", "", 409);
        throw new Error("unconfirmed dashboard reply");
      }
      return value;
    };
    const read = async (): Promise<DashboardReceipt | null> => {
      const payload = await rpc("read", scope);
      if (payload === null) return null;
      const receipt = dashboardReceipt.parse(payload);
      if (receipt.orderId !== input.orderId || receipt.created) throw new Error("unbound read");
      return receipt;
    };
    const send = (receipt: DashboardReceipt | null) =>
      json(
        {
          tenantId: config.tenantId,
          locationId: config.locationId,
          orderId: input.orderId,
          receipt,
        },
        200,
      );

    if (input.action === "read") return send(await read());
    const receipt = dashboardReceipt.parse(
      input.action === "claim"
        ? await rpc("claim", { ...scope, p_claim: input.claimId })
        : await rpc("record", {
            ...scope,
            p_claim: input.claimId,
            p_version: input.expectedVersion,
            p_state: input.outcome.kind,
            p_staff_id: input.outcome.kind === "staff_recorded" ? input.outcome.receiptId : null,
            p_fee_pence: input.outcome.kind === "staff_recorded" ? input.outcome.feePence : null,
          }),
    );
    if (receipt.orderId !== input.orderId || (receipt.created && receipt.claimId !== input.claimId))
      return ambiguous();
    if (
      input.action === "record" &&
      (receipt.created ||
        receipt.claimId !== input.claimId ||
        !receipt.claimedByCurrentActor ||
        receipt.state !== input.outcome.kind ||
        receipt.version < input.expectedVersion ||
        (input.outcome.kind === "staff_recorded" &&
          (receipt.staffDeliveryId !== input.outcome.receiptId ||
            receipt.staffFeePence !== input.outcome.feePence)))
    )
      return ambiguous();

    // A mutation may have succeeded even when a response or read-back fails.
    // Do not retry inside this handler or produce a new first-claim receipt.
    const saved = await read();
    const comparable = { ...receipt, created: false };
    if (
      !saved ||
      Object.keys(comparable).some(
        (key) => saved[key as keyof DashboardReceipt] !== comparable[key as keyof DashboardReceipt],
      )
    )
      return ambiguous();
    return send({ ...saved, created: receipt.created });
  } catch (error) {
    if (error instanceof CheckoutProblem) {
      if (error.status === 403) return forbidden();
      if (error.status === 409)
        return json(
          {
            error: error.code,
            message: "No new dashboard submission was granted. Check the original claim.",
          },
          409,
        );
      return json({ error: error.code }, error.status);
    }
    return ambiguous();
  }
}
