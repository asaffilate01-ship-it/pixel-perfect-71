import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { CheckoutProblem } from "./mealdeck-checkout-selection";
import {
  EXTERNAL_COURIER_PROVIDERS,
  type ExternalCourierProvider,
} from "./mealdeck-courier-booking";
import {
  lookupJustEatGoDelivery,
  lookupUberDirectDelivery,
  type CourierBookingProviderResult,
  type CourierBookingReference,
} from "./mealdeck-courier-booking-providers.server";
import {
  CourierEventError,
  MAX_COURIER_EVENT_BYTES,
  courierRecoveryProviderEnabled,
  parseAuthenticatedCourierEvent,
  readCourierEventConfig,
} from "./mealdeck-courier-events.server";
import {
  CourierRecoverySessionError,
  readCourierRecoverySession,
} from "./mealdeck-courier-recovery-session.server";
import {
  createPaymentClients,
  PAYMENT_NO_STORE,
  readPaymentInput,
} from "./mealdeck-payment-server-core";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";

const providerSchema = z.enum(EXTERNAL_COURIER_PROVIDERS);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const timestamp = z.iso.datetime({ offset: true });
const recordSchema = z
  .strictObject({
    attemptId: z.uuid(),
    orderId: z.uuid(),
    provider: providerSchema,
    account: id,
    live: z.literal(true),
    reference: z.string().regex(/^md_[0-9a-f]{32}$/),
    quoteId: id,
    amountPence: z.number().int().min(0).max(100_000),
    providerBookingId: id.nullable(),
    version: z.number().int().positive().safe(),
  })
  .refine((value) => value.reference === "md_" + value.attemptId.replaceAll("-", ""));
const claimSchema = z
  .strictObject({
    leaseId: z.uuid(),
    leaseUntil: timestamp,
    expectedVersion: z.number().int().positive().safe(),
    providerBookingIdHint: z
      .string()
      .regex(/^del_[A-Za-z0-9_-]{1,100}$/)
      .nullable(),
    record: recordSchema,
  })
  .refine((value) => value.expectedVersion === value.record.version);
const claimsSchema = z.strictObject({
  tenantId: z.uuid(),
  locationId: z.uuid(),
  provider: providerSchema,
  account: id,
  live: z.literal(true),
  claims: z.array(claimSchema).max(1),
});
const finishSchema = z.strictObject({
  saved: z.boolean(),
  conflict: z.boolean(),
  verified: z.boolean(),
});
const receiptSchema = z.strictObject({ received: z.literal(true), duplicate: z.boolean() });

const fail = (code: string, status: number) =>
  Response.json({ error: code }, { status, headers: PAYMENT_NO_STORE });
const methodNotAllowed = () =>
  Response.json(
    { error: "method_not_allowed" },
    { status: 405, headers: { ...PAYMENT_NO_STORE, Allow: "POST" } },
  );

function databaseFetcher(fetcher: typeof fetch, timeoutMs: number): typeof fetch {
  return (input, init) => {
    const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
    return fetcher(input, {
      ...init,
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]),
    });
  };
}

/** Preserve the exact bytes used by provider signatures. A size header is only
 * an early rejection; the streamed limit remains authoritative. */
async function eventBody(request: Request): Promise<Uint8Array> {
  if (
    !/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? "") ||
    ![null, "identity"].includes(request.headers.get("Content-Encoding"))
  )
    throw new CheckoutProblem("invalid_content_type", "Use an unencoded JSON event.", 415);
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_COURIER_EVENT_BYTES))
    throw new CheckoutProblem("request_too_large", "Event exceeds the accepted size.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new CheckoutProblem("invalid_event", "An event body is required.", 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
    void reader.cancel().catch(() => undefined);
  }, 5000);
  try {
    while (true) {
      const next = await reader.read();
      if (controller.signal.aborted)
        throw new CheckoutProblem("event_read_timeout", "The event body timed out.", 408);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_COURIER_EVENT_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new CheckoutProblem("request_too_large", "Event exceeds the accepted size.", 413);
      }
      chunks.push(next.value);
    }
    if (!size) throw new CheckoutProblem("invalid_event", "An event body is required.", 400);
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return body;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

/** Webhooks only durably request a check of the original booking. The event's
 * delivery status, courier position and customer fields never update an order. */
export async function handleCourierEventRequest(
  request: Request,
  provider: string,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed();
  const parsedProvider = providerSchema.safeParse(provider);
  if (!parsedProvider.success) return fail("provider_not_found", 404);
  const snapshot = Object.freeze({ ...env });
  const config = readCourierEventConfig(snapshot, parsedProvider.data);
  if (!config) return fail("courier_events_unavailable", 503);
  try {
    const signal = await parseAuthenticatedCourierEvent(
      await eventBody(request),
      request.headers,
      config,
      clock,
    );
    // Correctly authenticated unrelated event types do not create stored work.
    if (!signal) return Response.json({ received: true }, { headers: PAYMENT_NO_STORE });
    const clients = createPaymentClients(snapshot, databaseFetcher(fetcher, 4000));
    if (!clients) return fail("courier_events_unavailable", 503);
    const { data, error } = await clients.service.rpc("mealdeck_courier_event_receive", {
      p_tenant: clients.config.tenantId,
      p_location: clients.config.locationId,
      p_provider: signal.provider,
      p_account: signal.account,
      p_live: signal.live,
      p_event_id: signal.eventId,
      p_digest: signal.bodySha256,
      p_occurred_at: signal.eventAt,
      p_kind: signal.kind,
      p_reference: signal.reference,
      p_quote_id: signal.quoteId,
      p_provider_booking_id: signal.providerBookingId,
    });
    if (error || !receiptSchema.safeParse(data).success)
      return fail("courier_event_not_saved", 503);
    // Matched, unmatched and duplicate receipts deliberately have the same body.
    return Response.json({ received: true }, { headers: PAYMENT_NO_STORE });
  } catch (error) {
    if (error instanceof CourierEventError) return fail(error.code, error.status);
    if (error instanceof CheckoutProblem) return fail(error.code, error.status);
    return fail("courier_events_unavailable", 503);
  }
}

function authorizedWorker(request: Request, env: MealDeckRuntimeEnv): boolean {
  const secret = env["MEALDECK_COURIER_RECOVERY_WORKER_SECRET"];
  const header = request.headers.get("Authorization") ?? "";
  if (
    !secret ||
    !/^[A-Za-z0-9_-]{32,256}$/.test(secret) ||
    !/^Bearer [A-Za-z0-9_-]{32,256}$/.test(header)
  )
    return false;
  return timingSafeEqual(
    createHash("sha256").update(header.slice(7)).digest(),
    createHash("sha256").update(secret).digest(),
  );
}

function accountFor(env: MealDeckRuntimeEnv, provider: ExternalCourierProvider): string | null {
  const value =
    env[
      provider === "uber_direct"
        ? "MEALDECK_UBER_DIRECT_CUSTOMER_ID"
        : "MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID"
    ];
  return id.safeParse(value).success ? value! : null;
}

/** One leased GET per invocation. A bounded supervisor alternates the two
 * providers. Nothing in this handler can create, cancel or replace a delivery. */
export async function handleCourierRecoveryWorker(
  request: Request,
  env: MealDeckRuntimeEnv,
  fetcher: typeof fetch = fetch,
  clock: () => number = Date.now,
): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed();
  const snapshot = Object.freeze({ ...env });
  if (!authorizedWorker(request, snapshot)) return fail("worker_unauthorized", 401);
  try {
    const input = z
      .strictObject({ provider: providerSchema })
      .safeParse(await readPaymentInput(request, 1024));
    if (!input.success) return fail("invalid_worker_request", 400);
    const provider = input.data.provider;
    if (!courierRecoveryProviderEnabled(snapshot, provider))
      return fail("courier_recovery_unavailable", 503);
    const account = accountFor(snapshot, provider),
      clients = createPaymentClients(snapshot, databaseFetcher(fetcher, 5000));
    if (!clients || !account) return fail("courier_recovery_unavailable", 503);
    const scope = {
      p_tenant: clients.config.tenantId,
      p_location: clients.config.locationId,
      p_provider: provider,
      p_account: account,
      p_live: true,
    };
    const { data, error } = await clients.service.rpc("mealdeck_courier_recovery_claim", {
      ...scope,
      p_limit: 1,
    });
    const parsed = claimsSchema.safeParse(data);
    if (
      error ||
      !parsed.success ||
      parsed.data.tenantId !== clients.config.tenantId ||
      parsed.data.locationId !== clients.config.locationId ||
      parsed.data.provider !== provider ||
      parsed.data.account !== account
    )
      return fail("courier_recovery_claim_failed", 503);
    const claim = parsed.data.claims[0];
    if (!claim)
      return Response.json(
        { processed: 0, verified: 0, deferred: 0, conflicts: 0 },
        { headers: PAYMENT_NO_STORE },
      );
    const record = claim.record;
    if (
      record.provider !== provider ||
      record.account !== account ||
      Date.parse(claim.leaseUntil) - clock() < 20_000 ||
      Date.parse(claim.leaseUntil) - clock() > 125_000 ||
      (claim.providerBookingIdHint !== null &&
        (provider !== "uber_direct" ||
          (record.providerBookingId !== null &&
            claim.providerBookingIdHint !== record.providerBookingId)))
    )
      return fail("courier_recovery_claim_failed", 503);

    const reference: CourierBookingReference = {
      attemptId: record.attemptId,
      idempotencyKey: record.reference,
      vendorOrderId: record.reference,
      quoteId: record.quoteId,
      providerBookingId: record.providerBookingId ?? claim.providerBookingIdHint,
      amountPence: record.amountPence,
    };
    let result: CourierBookingProviderResult | null = null;
    let problem: string | null = null;
    if (provider === "uber_direct" && !reference.providerBookingId) {
      problem = "original_reference_required";
    } else {
      try {
        const session = await readCourierRecoverySession(record, snapshot, fetcher);
        if (Date.parse(claim.leaseUntil) - clock() < 10_000) {
          problem = "provider_unavailable";
        } else {
          result =
            session.provider === "uber_direct"
              ? await lookupUberDirectDelivery(reference, session.config, fetcher, clock)
              : await lookupJustEatGoDelivery(reference, session.config, fetcher, clock);
        }
      } catch (error) {
        problem =
          error instanceof CourierRecoverySessionError ? error.problem : "provider_unavailable";
      }
    }
    // Network failures retain historical verified evidence without refreshing it.
    if (result?.reason === "provider_unavailable") {
      result = null;
      problem = "provider_unavailable";
    } else if (result?.reason === "binding_mismatch") {
      problem = "identity_mismatch";
    } else if (result && result.outcome !== "verified") {
      problem =
        result.reason === "invalid_configuration" ? "configuration_changed" : "response_uncertain";
    }
    const finished = await clients.service.rpc("mealdeck_courier_recovery_finish", {
      ...scope,
      p_attempt: record.attemptId,
      p_lease: claim.leaseId,
      p_expected_version: claim.expectedVersion,
      p_result: result,
      p_problem: problem,
    });
    const saved = finishSchema.safeParse(finished.data);
    if (
      finished.error ||
      !saved.success ||
      (!saved.data.saved && !saved.data.conflict) ||
      (saved.data.saved && saved.data.conflict) ||
      (saved.data.verified && (!saved.data.saved || result?.outcome !== "verified"))
    )
      return fail("courier_recovery_result_not_saved", 503);
    return Response.json(
      {
        processed: 1,
        verified: saved.data.verified ? 1 : 0,
        deferred: saved.data.saved && !saved.data.verified ? 1 : 0,
        conflicts: saved.data.conflict ? 1 : 0,
      },
      { headers: PAYMENT_NO_STORE },
    );
  } catch (error) {
    if (error instanceof CheckoutProblem) return fail(error.code, error.status);
    return fail("courier_recovery_unavailable", 503);
  }
}
