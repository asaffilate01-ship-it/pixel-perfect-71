import { readFileSync } from "node:fs";
import { handleCounter } from "../src/lib/counter-link.server";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { expect, test } from "bun:test";
import {
  handleOnlineCheckoutRequest,
  handleMealDeckStripeWebhook,
} from "../src/lib/mealdeck-online-checkout.server";
import { handleSharedPaymentsRequest } from "../src/lib/mealdeck-shared-payments.server";
import { parseSharedPaymentResult } from "../src/lib/mealdeck-shared-payments";
import { handleTerminalRequest } from "../src/lib/mealdeck-terminal.server";
import { asActor, createDatabase } from "./postgres/harness.mjs";
import { setupSharedPaymentsFixture } from "./postgres/shared-terminal-payments-fixture.mjs";
import { buildCheckoutDomainSql } from "../deploy/mealdeck/checkout-domain.mjs";
import { buildCheckoutSessionPathsSql } from "../deploy/mealdeck/checkout-session-paths.mjs";
import { buildOrderingRoomsSql } from "../deploy/mealdeck/ordering-rooms.mjs";
import { handleGroupOrdersRequest } from "../src/lib/mealdeck-group-rooms.server";
import { groupOrderResultSchema } from "../src/lib/mealdeck-group-rooms";
import { MEALDECK_STRIPE_API_VERSION } from "../src/lib/mealdeck-stripe.server";
import { setupStaffCashOrdersFixture } from "./postgres/staff-cash-orders-fixture.mjs";
import { buildStaffCashOrdersSql } from "../deploy/mealdeck/staff-cash-orders.mjs";
import {
  uuid_ossp,
  installSimpleMenuPublicationDependencies,
  createPublishedSimpleProduct,
} from "./postgres/simple-menu-publication-fixture.mjs";
import { handleCashOrdersRequest } from "../src/lib/mealdeck-cash-orders.server";
import { handlePublicMenuRequest } from "../src/lib/mealdeck-public-menu.server";

/** A real HTTP-handler -> Supabase named-RPC -> PostgreSQL contract test.
 * Auth and Stripe are simulated external services. Mock live-mode data exercises
 * public trading; the transport never performs an external payment call. No RPC result, price,
 * payment state, permission check or kitchen release is mocked.
 * There is deliberately no fallback to global fetch: unexpected URLs fail.
 */
async function integrationFixture(
  checkoutHostname = "checkout.stripe.com",
  orderingRooms = false,
  checkoutPath: "c" | "g" = "c",
  simplePublication = false,
  tradingTime = "2026-12-24T17:00:00Z",
) {
  const db = await createDatabase(false, { uuid_ossp });
  try {
    const f = simplePublication
      ? await setupStaffCashOrdersFixture(db)
      : await setupSharedPaymentsFixture(db);
    if (simplePublication) {
      await db.exec(buildStaffCashOrdersSql());
      await installSimpleMenuPublicationDependencies(db);
    } else {
      await db.exec(buildCheckoutDomainSql());
      await db.exec(buildCheckoutSessionPathsSql());
      if (orderingRooms) await db.exec(buildOrderingRoomsSql());
    }
    const env = {
      MEALDECK_SUPABASE_URL: "https://paymentintegration.supabase.co",
      MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_payment_integration_fixture",
      MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_payment_integration_fixture",
      MEALDECK_TENANT_ID: f.tenantId,
      MEALDECK_LUTON_LOCATION_ID: f.locationId,
      MEALDECK_STRIPE_SECRET_KEY: "sk_live_" + "a".repeat(32),
      MEALDECK_STRIPE_WEBHOOK_SECRET: "whsec_" + "b".repeat(32),
      MEALDECK_STRIPE_ACCOUNT_ID: "acct_Fixture",
      MEALDECK_STRIPE_MODE: "live",
      MEALDECK_STRIPE_CHECKOUT_HOST:
        checkoutHostname === "pay.mealdeck.co.uk" ? checkoutHostname : "",
      MEALDECK_CHECKOUT_INTEGRATION_APPROVED: "signed-off",
      MEALDECK_ONLINE_CHECKOUT_ENABLED: "true",
      MEALDECK_COUNTER_ENABLED: "false",
      MEALDECK_SHARED_PAYMENTS_ENABLED: "true",
      MEALDECK_GROUP_LINK_SECRET: "g".repeat(43),
      MEALDECK_TERMINAL_ENABLED: "true",
      MEALDECK_TERMINAL_INTEGRATION_APPROVED: "signed-off",
      MEALDECK_STRIPE_TERMINAL_LOCATION_ID: "tml_Fixture",
    };
    const tokens = {
      organiser: "o".repeat(48),
      participant: "p".repeat(48),
      staff: "s".repeat(48),
    };
    const users = new Map([
      [tokens.organiser, f.customer],
      [tokens.participant, f.otherCustomer],
      [tokens.staff, f.owner],
    ]);
    const rpcCalls: { name: string; role: string; args: Record<string, unknown> }[] = [];
    const rpcErrors: { name: string; code: string; message: string }[] = [];
    const providerCalls: { path: string; method: string; key: string | null }[] = [];
    const deniedProviderPermissions = new Set<string>();
    const unexpectedRequests: string[] = [];
    let rpcQueue: Promise<unknown> = Promise.resolve();
    let sequence = 0;
    type Intent = {
      id: string;
      amount: number;
      amount_received: number;
      currency: string;
      livemode: boolean;
      status: string;
      capture_method: string;
      payment_method_types: string[];
      metadata: Record<string, string>;
      latest_charge: Record<string, unknown> | null;
      client_secret: string;
    };
    type Session = {
      id: string;
      mode: string;
      status: string;
      payment_status: string;
      amount_total: number;
      currency: string;
      livemode: boolean;
      client_reference_id: string;
      metadata: Record<string, string>;
      payment_intent: Intent | null;
      expires_at: number;
      url: string | null;
    };
    const intents = new Map<string, Intent>();
    const sessions = new Map<string, Session>();
    const events = new Map<string, Record<string, unknown>>();
    const creations = new Map<string, { form: string; response: unknown }>();
    const metadata = (form: URLSearchParams, prefix = "metadata") =>
      Object.fromEntries(
        [...form]
          .filter(([key]) => key.startsWith(prefix + "["))
          .map(([key, value]) => [key.slice(prefix.length + 1, -1), value]),
      );
    const newIntent = (amount: number, meta: Record<string, string>, method: string) => {
      const id = "pi_http" + ++sequence;
      const intent: Intent = {
        id,
        amount,
        amount_received: 0,
        currency: "gbp",
        livemode: true,
        status: "requires_payment_method",
        capture_method: "automatic",
        payment_method_types: [method],
        metadata: meta,
        latest_charge: null,
        client_secret: id + "_secret_fixture",
      };
      intents.set(id, intent);
      return intent;
    };
    const captureIntent = (id: string) => {
      const intent = intents.get(id);
      assert.ok(intent, "The simulated provider must already own the intent");
      intent.status = "succeeded";
      intent.amount_received = intent.amount;
      intent.latest_charge = {
        id: "ch_http" + ++sequence,
        payment_intent: id,
        amount: intent.amount,
        amount_captured: intent.amount,
        amount_refunded: 0,
        disputed: false,
        currency: "gbp",
        livemode: true,
        status: "succeeded",
        paid: true,
        captured: true,
        payment_method_details: { type: intent.payment_method_types[0] },
      };
    };
    const captureSession = (checkoutUrl: string) => {
      const id = new URL(checkoutUrl).pathname.split("/").at(-1)!;
      const session = sessions.get(id);
      assert.ok(session, "Only a created Checkout session can be paid");
      session.payment_intent = newIntent(session.amount_total, session.metadata, "card");
      captureIntent(session.payment_intent.id);
      session.status = "complete";
      session.payment_status = "paid";
      session.url = null;
      return session;
    };
    const bridgeRpc = async (name: string, args: Record<string, unknown>, headers: Headers) => {
      assert.match(name, /^(?:mealdeck_[a-z_]+|md_counter_(?:transfer|payment|direct_cash))$/);
      const role =
        headers.get("apikey") === env.MEALDECK_CHECKOUT_SERVER_KEY ? "service_role" : "anon";
      assert.ok(
        [env.MEALDECK_CHECKOUT_SERVER_KEY, env.MEALDECK_SUPABASE_PUBLISHABLE_KEY].includes(
          headers.get("apikey") ?? "",
        ),
      );
      rpcCalls.push({ name, role, args: structuredClone(args) });
      // Ask PostgreSQL for the actual signature. Handwritten parameter maps or
      // a mocked .rpc() could conceal the contract drift this test must detect.
      const candidates = (
        await db.query(
          `select coalesce(p.proargnames,array[]::text[]) names,
        array(select format_type(t,null) from unnest(p.proargtypes) t) types
        from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=$1 and p.prokind='f'`,
          [name],
        )
      ).rows;
      const signature = candidates.find(
        (row: { names: string[] }) =>
          row.names.length === Object.keys(args).length &&
          row.names.every((key: string) => Object.hasOwn(args, key)),
      );
      if (!signature) {
        const error = {
          name,
          code: "PGRST202",
          message:
            "No exact named RPC signature: " + name + "(" + Object.keys(args).join(",") + ")",
        };
        rpcErrors.push(error);
        return Response.json(error, { status: 404 });
      }
      const names: string[] = signature.names;
      const types: string[] = signature.types;
      const values = names.map((key, index) =>
        types[index] === "jsonb" && args[key] !== null ? JSON.stringify(args[key]) : args[key],
      );
      for (const key of names) assert.match(key, /^p_[a-z0-9_]+$/);
      try {
        const result = await asActor(
          db,
          null,
          () =>
            db.query(
              `select public.${name}(${names.map((key, index) => '"' + key + '" => $' + (index + 1) + "::" + types[index]).join(",")}) result`,
              values,
            ),
          role,
        );
        const data = result.rows[0].result;
        // Give every positive checkout scenario the same open Luton trading day.
        // Keep real DB permissions, kitchen state, expiry and provider timestamps.
        if (
          (name === "mealdeck_online_checkout_status" ||
            name === "mealdeck_checkout_status_for_customer") &&
          data?.openingOffer?.serverNow
        ) {
          data.openingOffer.serverNow = tradingTime;
        }
        return Response.json(data);
      } catch (error) {
        const failure = {
          name,
          code: (error as { code?: string }).code ?? "XX000",
          message: (error as Error).message,
        };
        rpcErrors.push(failure);
        return Response.json(failure, { status: 400 });
      }
    };
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin === env.MEALDECK_SUPABASE_URL && url.pathname === "/auth/v1/user") {
        const userId = users.get(
          (request.headers.get("Authorization") ?? "").replace(/^Bearer /, ""),
        );
        if (!userId) return Response.json({ message: "Invalid fixture token" }, { status: 401 });
        const user = (
          await db.query(
            "select id,email,email_confirmed_at,is_anonymous from auth.users where id=$1",
            [userId],
          )
        ).rows[0];
        return Response.json(user);
      }
      if (url.origin === env.MEALDECK_SUPABASE_URL && url.pathname.startsWith("/rest/v1/rpc/")) {
        assert.equal(request.method, "POST");
        const name = url.pathname.split("/").at(-1)!;
        const args = (await request.json()) as Record<string, unknown>;
        const pending = rpcQueue.then(() => bridgeRpc(name, args, request.headers));
        rpcQueue = pending.catch(() => undefined);
        return pending;
      }
      if (url.origin === "https://api.stripe.com") {
        assert.equal(
          request.headers.get("Authorization"),
          "Bearer " + env.MEALDECK_STRIPE_SECRET_KEY,
        );
        assert.equal(request.headers.get("Stripe-Version"), MEALDECK_STRIPE_API_VERSION);
        const path = url.pathname.replace(/^\/v1\//, "");
        const key = request.headers.get("Idempotency-Key");
        providerCalls.push({ path, method: request.method, key });
        if (deniedProviderPermissions.has(path))
          return Response.json(
            { error: { message: "Permission denied for " + env.MEALDECK_STRIPE_SECRET_KEY } },
            { status: 403 },
          );
        if (request.method === "GET") {
          if (path === "account")
            return Response.json({ id: "acct_Fixture", country: "GB", charges_enabled: true });
          if (path === "terminal/locations/tml_Fixture")
            return Response.json({
              id: "tml_Fixture",
              address: { country: "GB" },
              livemode: true,
            });
          if (path.startsWith("checkout/sessions/")) {
            const session = sessions.get(path.split("/").at(-1)!);
            assert.ok(session);
            return Response.json(session);
          }
          if (path.startsWith("payment_intents/")) {
            const intent = intents.get(path.split("/").at(-1)!);
            assert.ok(intent);
            return Response.json(intent);
          }
          if (path.startsWith("events/")) {
            const event = events.get(path.slice("events/".length));
            assert.ok(event);
            return Response.json(event);
          }
        }
        if (request.method === "POST" && ["checkout/sessions", "payment_intents"].includes(path)) {
          const form = new URLSearchParams(await request.text());
          // Endive removed this Session/PaymentIntent create parameter. Reject it
          // before creating or caching a provider object, as the real API does.
          if ([...form.keys()].some((name) => /^payment_method_types(?:\[|$)/.test(name)))
            return Response.json(
              {
                error: {
                  type: "invalid_request_error",
                  ...(path === "payment_intents"
                    ? { code: "payment_method_types_no_longer_supported" }
                    : {}),
                  param: "payment_method_types",
                },
              },
              { status: 400 },
            );
          assert.ok(key);
          const prior = creations.get(key);
          if (prior) {
            assert.equal(form.toString(), prior.form);
            return Response.json(prior.response);
          }
          const meta = metadata(form);
          assert.equal(meta.source, "mealdeck");
          let response: unknown;
          if (path === "checkout/sessions") {
            assert.deepEqual(
              [...form].filter(([name]) => /^allowed_payment_method_types(?:\[|$)/.test(name)),
              [["allowed_payment_method_types[0]", "card"]],
            );
            assert.equal(
              form.get("payment_method_options[card][request_three_d_secure]"),
              "automatic",
            );
            assert.deepEqual(metadata(form, "payment_intent_data[metadata]"), meta);
            const id = "cs_test_http" + ++sequence;
            const session: Session = {
              id,
              mode: form.get("mode")!,
              status: "open",
              payment_status: "unpaid",
              amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
              currency: form.get("line_items[0][price_data][currency]")!,
              livemode: true,
              client_reference_id: form.get("client_reference_id")!,
              metadata: meta,
              payment_intent: null,
              expires_at: Number(form.get("expires_at")),
              url:
                "https://" + checkoutHostname + "/" + checkoutPath + "/pay/" + id + "#fixture%2B",
            };
            assert.equal(form.get("line_items[0][quantity]"), "1");
            sessions.set(id, session);
            response = session;
          } else {
            assert.deepEqual(
              [...form].filter(([name]) => /^allowed_payment_method_types(?:\[|$)/.test(name)),
              [["allowed_payment_method_types[0]", "card_present"]],
            );
            assert.equal(form.get("capture_method"), "automatic");
            response = newIntent(
              Number(form.get("amount")),
              meta,
              form.get("allowed_payment_method_types[0]")!,
            );
          }
          creations.set(key, { form: form.toString(), response: structuredClone(response) });
          return Response.json(response);
        }
      }
      unexpectedRequests.push(request.method + " " + request.url);
      throw new Error(
        "External HTTP is disabled in payment integration: " + request.method + " " + request.url,
      );
    }) as typeof fetch;
    const post = async (
      endpoint:
        "counter" | "checkout" | "group-payments" | "terminal" | "group-orders" | "ops/cash",
      body: unknown,
      actor?: keyof typeof tokens,
      cookie?: string,
    ) => {
      const handler =
        endpoint === "counter"
          ? handleCounter
          : endpoint === "ops/cash"
            ? handleCashOrdersRequest
            : endpoint === "checkout"
              ? handleOnlineCheckoutRequest
              : endpoint === "group-orders"
                ? handleGroupOrdersRequest
                : endpoint === "terminal"
                  ? handleTerminalRequest
                  : handleSharedPaymentsRequest;
      const response = await handler(
        new Request("https://mealdeck.co.uk/api/" + endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://mealdeck.co.uk",
            ...(actor ? { Authorization: "Bearer " + tokens[actor] } : {}),
            ...(cookie ? { Cookie: cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
        env,
        fetcher,
        () => Date.parse("2026-11-09T00:00:00Z"),
      );
      return { response, body: await response.json() };
    };
    const webhook = async (session: Session) => {
      const event = {
        id: "evt_http" + ++sequence,
        type: "checkout.session.completed",
        livemode: true,
        data: { object: { id: session.id } },
      };
      events.set(event.id, event);
      const raw = JSON.stringify(event);
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = createHmac("sha256", env.MEALDECK_STRIPE_WEBHOOK_SECRET)
        .update(timestamp + "." + raw)
        .digest("hex");
      return handleMealDeckStripeWebhook(
        new Request("https://mealdeck.co.uk/api/stripe/webhook", {
          method: "POST",
          headers: { "Stripe-Signature": `t=${timestamp},v1=${signature}` },
          body: raw,
        }),
        env,
        fetcher,
      );
    };
    return {
      db,
      f,
      env,
      post,
      webhook,
      captureSession,
      captureIntent,
      rpcCalls,
      rpcErrors,
      providerCalls,
      deniedProviderPermissions,
      unexpectedRequests,
      intents,
      sessions,
      creations,
      fetcher,
      tokens,
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}

function successful(result: { response: Response; body: unknown }) {
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  expect(result.response.headers.get("Cache-Control")).toContain("no-store");
  return result.body;
}

test("published simple products cross real public, online, cash, Terminal and group SQL boundaries; withdrawal preserves original recovery", async () => {
  const h = await integrationFixture("checkout.stripe.com", true, "c", true);
  try {
    const product = await createPublishedSimpleProduct(h.db, h.f, {
      brandSlug: "skorch-burgers",
      sectionId: "sides",
      pricePence: 725,
    });
    expect(product.sku).not.toBe("md-simple-" + product.itemId);
    const publicResponse = await handlePublicMenuRequest(
      new Request("https://mealdeck.co.uk/api/public/menu"),
      h.env,
      h.fetcher,
    );
    assert.equal(publicResponse.status, 200, JSON.stringify(h.rpcErrors));
    const publicMenu = await publicResponse.json();
    expect(
      publicMenu.items.find((item: { sku: string }) => item.sku === product.sku),
    ).toMatchObject({
      name: product.document.name,
      pricePence: 725,
      publication: { kind: "simple", brandId: "skorch-burgers", sectionId: "sides", revision: 1 },
    });
    expect(JSON.stringify(publicMenu)).not.toContain(product.itemId);
    const oldNative = await h.post("terminal", { action: "catalogue" }, "staff");
    successful(oldNative);
    expect(JSON.stringify(oldNative.body)).not.toContain(product.sku);
    const newNative = await h.post(
      "terminal",
      { action: "catalogue", catalogueVersion: 2 },
      "staff",
    );
    successful(newNative);
    expect(JSON.stringify(newNative.body)).toContain(product.sku);
    const pick = { brandId: "skorch-burgers", itemId: product.sku, quantity: 1, selections: {} };
    const quoteInput = {
      action: "quote",
      fulfilment: "pickup",
      picks: [pick],
      packing: { cutleryRequested: true, separateBags: false, bagCount: 1, allocations: [] },
    };
    const online = await h.post("checkout", quoteInput, "organiser");
    successful(online);
    expect(online.body.quote.grossPence).toBe(725);
    expect(online.body.quote.lines[0].name).toBe(product.document.name);
    const pay = {
      action: "pay",
      quoteId: online.body.quote.quoteId,
      attemptId: h.f.next(),
      reviewConfirmed: true,
    };
    const prepared = await h.post("checkout", pay, "organiser");
    successful(prepared);
    expect(prepared.body.orderId).toBeTruthy();
    const terminal = await h.post("terminal", quoteInput, "staff");
    successful(terminal);
    expect(terminal.body.quote.grossPence).toBe(725);
    const cashInput = {
      ...quoteInput,
      tenantId: h.f.tenantId,
      locationId: h.f.locationId,
      customerName: "Synthetic Customer",
      customerPhone: "+447700900123",
    };
    const cash = await h.post("ops/cash", cashInput, "staff");
    successful(cash);
    expect(cash.body.quote.grossPence).toBe(725);
    const cashAttempt = h.f.next();
    const cashConfirmed = await h.post(
      "ops/cash",
      {
        action: "confirm",
        tenantId: h.f.tenantId,
        locationId: h.f.locationId,
        quoteId: cash.body.quote.quoteId,
        attemptId: cashAttempt,
        cashReceived: true,
      },
      "staff",
    );
    successful(cashConfirmed);
    expect(cashConfirmed.body.order.verifiedPaid).toBe(true);

    const session = await handleGroupOrdersRequest(
      new Request("https://mealdeck.co.uk/api/group-orders"),
      h.env,
      h.fetcher,
      () => Date.parse("2026-11-09T00:00:00Z"),
    );
    expect(session.status).toBe(200);
    const cookie = session.headers.get("Set-Cookie")!.split(";")[0]!;
    const created = await h.post(
      "group-orders",
      {
        action: "create",
        attemptId: h.f.next(),
        name: "Synthetic Host",
        inviteNames: [],
        paymentMode: "organiser",
        fulfilment: "pickup",
        cutleryRequested: true,
      },
      "organiser",
      cookie,
    );
    successful(created);
    const roomId = created.body.room.roomId;
    const saved = await h.post(
      "group-orders",
      { action: "save", roomId, version: created.body.room.people[0].version, picks: [pick] },
      undefined,
      cookie,
    );
    successful(saved);
    const ready = await h.post(
      "group-orders",
      { action: "ready", roomId, version: saved.body.room.people[0].version, ready: true },
      undefined,
      cookie,
    );
    successful(ready);
    const freeze = {
      action: "finalize",
      roomId,
      revision: ready.body.room.revision,
      attemptId: h.f.next(),
      reviewConfirmed: true,
    };
    const frozen = await h.post("group-orders", freeze, "organiser", cookie);
    successful(frozen);
    expect(frozen.body.room.orderId).toBeTruthy();
    expect(frozen.body.payment.bags[0].name).toBe("Synthetic Host");
    expect(frozen.body.payment.totalPence).toBe(online.body.quote.totalPence);

    await product.change(await product.context(), "withdraw");
    const after = await handlePublicMenuRequest(
      new Request("https://mealdeck.co.uk/api/public/menu"),
      h.env,
      h.fetcher,
    );
    expect(after.status).toBe(200);
    expect(JSON.stringify(await after.json())).not.toContain(product.sku);
    for (const [endpoint, body, actor] of [
      ["checkout", quoteInput, "organiser"],
      ["terminal", quoteInput, "staff"],
      ["ops/cash", cashInput, "staff"],
    ] as const) {
      const rejected = await h.post(endpoint, body, actor);
      expect(rejected.response.status).toBe(409);
      expect(rejected.body.error).toBe("item_unavailable");
    }
    const freshMaterialisation = await h.post(
      "terminal",
      { action: "prepare", quoteId: terminal.body.quote.quoteId, attemptId: h.f.next() },
      "staff",
    );
    expect(freshMaterialisation.response.status).toBeGreaterThanOrEqual(400);
    const readsBeforeRecovery = h.rpcCalls.filter(
      (call) => call.name === "mealdeck_checkout_simple_products",
    ).length;
    const resumed = await h.post("checkout", pay, "organiser");
    successful(resumed);
    expect(resumed.body).toEqual(prepared.body);
    const originalCash = await h.post(
      "ops/cash",
      {
        action: "status",
        tenantId: h.f.tenantId,
        locationId: h.f.locationId,
        quoteId: cash.body.quote.quoteId,
        attemptId: cashAttempt,
      },
      "staff",
    );
    successful(originalCash);
    expect(originalCash.body.order.orderId).toBe(cashConfirmed.body.order.orderId);
    const originalRoom = await h.post("group-orders", freeze, "organiser", cookie);
    successful(originalRoom);
    expect(originalRoom.body.room.orderId).toBe(frozen.body.room.orderId);
    expect(
      h.rpcCalls.filter((call) => call.name === "mealdeck_checkout_simple_products"),
    ).toHaveLength(readsBeforeRecovery);
    expect(
      h.rpcCalls
        .filter((call) => call.name === "mealdeck_checkout_simple_products")
        .every(
          (call) =>
            call.role === "service_role" &&
            call.args["p_tenant"] === h.f.tenantId &&
            call.args["p_location"] === h.f.locationId,
        ),
    ).toBe(true);
    expect(h.rpcErrors.filter((error) => error.code === "PGRST202")).toEqual([]);
    expect(h.unexpectedRequests).toEqual([]);
  } finally {
    await h.db.close();
  }
}, 30_000);

test("Christmas closure rejects a new pickup before quoting or contacting the provider", async () => {
  const h = await integrationFixture(
    "checkout.stripe.com",
    false,
    "c",
    false,
    "2026-12-25T18:00:00Z",
  );
  try {
    const result = await h.post(
      "checkout",
      {
        action: "quote",
        fulfilment: "pickup",
        picks: [{ brandId: "skorch-burgers", itemId: h.f.ace.id, quantity: 1, selections: {} }],
        packing: { cutleryRequested: false, separateBags: false, bagCount: 1, allocations: [] },
      },
      "organiser",
    );
    expect(result.response.status).toBe(503);
    expect(result.body).toMatchObject({ error: "closed_today" });
    expect(h.providerCalls).toHaveLength(0);
    expect(h.unexpectedRequests).toEqual([]);
  } finally {
    await h.db.close();
  }
}, 30_000);

async function verifyGroupAndPhonePayments(hostname: string, checkoutPath: "c" | "g" = "c") {
  const h = await integrationFixture(hostname, false, checkoutPath);
  try {
    const quoteInput = (quantity: number, group: boolean) => ({
      action: "quote",
      fulfilment: "pickup",
      picks: [{ brandId: "skorch-burgers", itemId: h.f.ace.id, quantity, selections: {} }],
      packing: {
        cutleryRequested: group,
        separateBags: group,
        bagCount: group ? 2 : 1,
        allocations: group
          ? [
              { lineId: "line-1", bag: 1, quantity: 1 },
              { lineId: "line-1", bag: 2, quantity: quantity - 1 },
            ]
          : [],
      },
    });
    const scalar = async (sql: string, args: unknown[] = []) =>
      Object.values((await h.db.query(sql, args)).rows[0])[0];
    const kitchenCount = (order: string) =>
      scalar("select count(*)::int n from public.kds_tickets where order_id=$1", [order]);
    const quote = await h.post("checkout", quoteInput(3, true), "organiser");
    successful(quote);
    expect(quote.body.quote).toMatchObject({
      grossPence: 1197,
      discountPence: 359,
      totalPence: 838,
    });
    const createInput = {
      action: "create",
      quoteId: quote.body.quote.quoteId,
      attemptId: h.f.next(),
      bagCount: 2,
      splitMode: "by_bag",
      reviewConfirmed: true,
    };
    const created = await h.post("group-payments", createInput, "organiser");
    successful(created);
    expect(parseSharedPaymentResult(created.body)).not.toBeNull();
    const room = created.body.room;
    expect(room.shares.map((share: { amountPence: number }) => share.amountPence)).toEqual([
      279, 559,
    ]);
    expect(room).toMatchObject({
      status: "awaiting_payment",
      totalPence: 838,
      paidPence: 0,
      remainingPence: 838,
    });
    expect(await kitchenCount(room.orderId)).toBe(0);
    const retry = await h.post("group-payments", createInput, "organiser");
    successful(retry);
    expect(retry.body.room.orderId).toBe(room.orderId);
    expect(
      await scalar(
        "select count(*)::int n from mealdeck_private.payment_orders where quote_id=$1",
        [quote.body.quote.quoteId],
      ),
    ).toBe(1);

    const invitation = new URL(
      created.body.inviteLinks.find((link: { bagNumber: number }) => link.bagNumber === 2).url,
    );
    const fragment = new URLSearchParams(invitation.hash.slice(1));
    const joined = await h.post("group-payments", {
      action: "join",
      roomId: room.roomId,
      shareId: fragment.get("share"),
      token: fragment.get("key"),
    });
    successful(joined);
    expect(parseSharedPaymentResult(joined.body)).not.toBeNull();
    expect(joined.body.room.viewer.role).toBe("participant");
    expect(joined.body.room.shares).toHaveLength(1);
    expect(joined.body.room.bags[0].number).toBe(2);
    expect(joined.body.room.lines[0].quantity).toBe(2);
    expect(JSON.stringify(joined.body)).not.toMatch(
      /example\.invalid|tokenHash|paymentIntentId|stripeAccount|requestHash|Fixture Customer/,
    );
    expect(JSON.stringify(joined.body)).not.toContain(fragment.get("key")!);
    const cookie = joined.response.headers.get("Set-Cookie")!.split(";")[0]!;
    expect(joined.response.headers.get("Set-Cookie")).toContain("HttpOnly");

    const participantAttempt = h.f.next();
    const participantPay = await h.post(
      "group-payments",
      {
        action: "pay",
        roomId: room.roomId,
        attemptId: participantAttempt,
        coverRemaining: false,
        reviewConfirmed: true,
      },
      "participant",
      cookie,
    );
    successful(participantPay);
    expect(new URL(participantPay.body.checkoutUrl).hostname).toBe(hostname);
    expect(new URL(participantPay.body.checkoutUrl).pathname).toStartWith(
      "/" + checkoutPath + "/pay/cs_test_http",
    );
    expect(participantPay.body.resumePayments).toEqual([
      { attemptId: participantAttempt, amountPence: 559, coverRemaining: false },
    ]);
    expect(await kitchenCount(room.orderId)).toBe(0);
    const pending = await h.post(
      "group-payments",
      { action: "reconcile", roomId: room.roomId },
      "organiser",
    );
    successful(pending);
    expect(pending.body.room.paidPence).toBe(0);
    expect(pending.body.resumePayments ?? []).toEqual([]);
    const resume = await h.post(
      "group-payments",
      {
        action: "pay",
        roomId: room.roomId,
        attemptId: participantAttempt,
        coverRemaining: false,
        reviewConfirmed: true,
      },
      "participant",
      cookie,
    );
    successful(resume);
    expect(resume.body.checkoutUrl).toBe(participantPay.body.checkoutUrl);
    expect(h.sessions.size).toBe(1);
    h.captureSession(participantPay.body.checkoutUrl);
    const partial = await h.post(
      "group-payments",
      { action: "reconcile", roomId: room.roomId },
      "organiser",
    );
    successful(partial);
    expect(partial.body.room).toMatchObject({
      status: "partially_paid",
      paidPence: 559,
      remainingPence: 279,
    });
    expect(await kitchenCount(room.orderId)).toBe(0);
    expect(
      await scalar("select payment_status from public.orders where id=$1", [room.orderId]),
    ).toBe("pending");

    const hostPay = await h.post(
      "group-payments",
      {
        action: "pay",
        roomId: room.roomId,
        attemptId: h.f.next(),
        coverRemaining: true,
        reviewConfirmed: true,
      },
      "organiser",
    );
    successful(hostPay);
    const finalSession = h.captureSession(hostPay.body.checkoutUrl);
    const webhook = await h.webhook(finalSession);
    expect(webhook.status).toBe(200);
    expect(await webhook.json()).toEqual({ received: true });
    const paid = await h.post(
      "group-payments",
      { action: "room", roomId: room.roomId },
      "organiser",
    );
    successful(paid);
    expect(paid.body.room).toMatchObject({
      status: "paid",
      totalPence: 838,
      paidPence: 838,
      remainingPence: 0,
      canPay: false,
    });
    expect(paid.body.room.handoffCode).toMatch(/^\d{4}$/);
    expect(await kitchenCount(room.orderId)).toBe(1);
    const settled = await h.post(
      "group-payments",
      { action: "reconcile", roomId: room.roomId },
      "organiser",
    );
    successful(settled);
    expect(await kitchenCount(room.orderId)).toBe(1);
    expect(
      await scalar("select count(*)::int n from public.mealdeck_pass_orders where order_id=$1", [
        room.orderId,
      ]),
    ).toBe(1);
    expect(
      await scalar("select accepted_at from public.orders where id=$1", [room.orderId]),
    ).toBeNull();
    expect(
      await scalar("select count(*)::int n from mealdeck_private.receipt_jobs where order_id=$1", [
        room.orderId,
      ]),
    ).toBe(0);

    const terminalQuote = await h.post("terminal", quoteInput(1, false), "staff");
    successful(terminalQuote);
    expect(terminalQuote.body.quote).toMatchObject({
      grossPence: 399,
      discountPence: 120,
      totalPence: 279,
    });
    const terminalAttempt = h.f.next();
    const prepared = await h.post(
      "terminal",
      {
        action: "prepare",
        quoteId: terminalQuote.body.quote.quoteId,
        attemptId: terminalAttempt,
      },
      "staff",
    );
    successful(prepared);
    expect(prepared.body.action).toBe("collect");
    expect(prepared.body.attempt.id).toBe(terminalAttempt);
    expect(prepared.body.order).toMatchObject({
      totalPence: 279,
      paidPence: 0,
      remainingPence: 279,
      canCollect: true,
    });
    expect(prepared.body.attempt.clientSecret).toBe(
      prepared.body.attempt.paymentIntentId + "_secret_fixture",
    );
    const terminalOrder = prepared.body.order.orderId;
    expect(await kitchenCount(terminalOrder)).toBe(0);
    h.captureIntent(prepared.body.attempt.paymentIntentId);
    const terminalPaid = await h.post(
      "terminal",
      { action: "reconcile", orderId: terminalOrder, attemptId: terminalAttempt },
      "staff",
    );
    successful(terminalPaid);
    expect(terminalPaid.body.action).toBe("none");
    expect(terminalPaid.body.attempt).toMatchObject({
      id: terminalAttempt,
      status: "succeeded",
      clientSecret: null,
    });
    expect(terminalPaid.body.order).toMatchObject({
      status: "paid",
      paidPence: 279,
      remainingPence: 0,
      canCollect: false,
    });
    expect(await kitchenCount(terminalOrder)).toBe(1);
    const lookup = await h.post(
      "terminal",
      { action: "lookup", reference: terminalPaid.body.order.handoffCode },
      "staff",
    );
    successful(lookup);
    expect(lookup.body.order).toMatchObject({
      orderId: terminalOrder,
      status: "paid",
      canCollect: false,
    });
    const providerCount = h.providerCalls.filter(
      (call) => call.method === "POST" && call.path === "payment_intents",
    ).length;
    const again = await h.post(
      "terminal",
      { action: "prepare", orderId: terminalOrder, attemptId: h.f.next() },
      "staff",
    );
    expect(again.response.status).toBe(409);
    expect(again.body.error).toBe("already_paid");
    expect(
      h.providerCalls.filter((call) => call.method === "POST" && call.path === "payment_intents"),
    ).toHaveLength(providerCount);
    expect(
      await scalar(
        "select count(*)::int n from mealdeck_private.payment_collections where order_id=$1",
        [terminalOrder],
      ),
    ).toBe(1);
    expect(await kitchenCount(terminalOrder)).toBe(1);

    expect(h.rpcErrors.filter((error) => error.code === "PGRST202")).toEqual([]);
    expect(
      h.rpcCalls
        .filter((call) => call.name !== "mealdeck_online_checkout_status")
        .every((call) => call.role === "service_role"),
    ).toBe(true);
    expect(
      h.rpcCalls.some(
        (call) => call.name === "mealdeck_online_checkout_status" && call.role === "anon",
      ),
    ).toBe(true);
    const captured = await scalar(
      "select sum(captured_pence)::int n from mealdeck_private.payment_collections",
    );
    expect(captured).toBe(1117);
    expect(h.unexpectedRequests).toEqual([]);
  } finally {
    await h.db.close();
  }
}

test.each(["checkout.stripe.com", "pay.mealdeck.co.uk"])(
  "group and phone HTTP payments through %s execute real scoped SQL and release only after verified full funding",
  (hostname) => verifyGroupAndPhonePayments(hostname, "c"),
  30_000,
);
test.each(["checkout.stripe.com", "pay.mealdeck.co.uk"])(
  "group and phone HTTP payments through %s /g/pay execute real scoped SQL and preserve verified full funding",
  (hostname) => verifyGroupAndPhonePayments(hostname, "g"),
  30_000,
);

test("restricted-key permission failures create no paid order, KDS ticket or receipt and never silently retry", async () => {
  const h = await integrationFixture();
  try {
    h.env.MEALDECK_STRIPE_SECRET_KEY = "rk_live_" + "aZ09".repeat(16);
    const quote = await h.post(
      "checkout",
      {
        action: "quote",
        fulfilment: "pickup",
        picks: [{ brandId: "skorch-burgers", itemId: h.f.ace.id, quantity: 1, selections: {} }],
        packing: { cutleryRequested: false, separateBags: false, bagCount: 1, allocations: [] },
      },
      "organiser",
    );
    successful(quote);
    const input = {
      action: "pay",
      quoteId: quote.body.quote.quoteId,
      attemptId: h.f.next(),
      reviewConfirmed: true,
    };
    h.deniedProviderPermissions.add("account");
    const deniedAccount = await h.post("checkout", input, "organiser");
    expect(deniedAccount.response.status).toBe(503);
    expect(deniedAccount.body.error).toBe("payment_service_unavailable");
    expect((await h.db.query("select count(*)::int n from public.orders")).rows[0].n).toBe(0);
    expect(h.rpcCalls.some((call) => call.name === "mealdeck_prepare_stripe_order")).toBe(false);
    expect(h.providerCalls).toEqual([{ path: "account", method: "GET", key: null }]);

    // A separate explicit request can get past account verification, but a
    // denied Session write still leaves the canonical order pending and unseen.
    h.deniedProviderPermissions.clear();
    h.deniedProviderPermissions.add("checkout/sessions");
    const deniedSession = await h.post("checkout", input, "organiser");
    expect(deniedSession.response.status).toBe(503);
    expect(deniedSession.body.error).toBe("payment_service_unavailable");
    expect(
      (await h.db.query("select payment_status::text,status::text,paid_at from public.orders"))
        .rows,
    ).toEqual([{ payment_status: "pending", status: "payment_pending", paid_at: null }]);
    expect((await h.db.query("select count(*)::int n from public.kds_tickets")).rows[0].n).toBe(0);
    expect(
      (await h.db.query("select count(*)::int n from mealdeck_private.receipt_jobs")).rows[0].n,
    ).toBe(0);
    expect(h.providerCalls.filter((call) => call.path === "checkout/sessions")).toHaveLength(1);
    expect(h.sessions.size).toBe(0);
    expect(h.rpcCalls.some((call) => /bind_stripe|reconcile_stripe/.test(call.name))).toBe(false);
    for (const result of [deniedAccount, deniedSession]) {
      expect(result.response.headers.get("Cache-Control")).toContain("no-store");
      expect(result.body).toEqual({
        error: "payment_service_unavailable",
        message: "Secure payment is temporarily unavailable. Please try again.",
      });
      expect(JSON.stringify(result.body)).not.toContain(h.env.MEALDECK_STRIPE_SECRET_KEY);
      expect(JSON.stringify(result.body)).not.toContain("Permission denied for");
      expect(result.body.checkoutUrl).toBeUndefined();
    }
    expect(h.unexpectedRequests).toEqual([]);
  } finally {
    await h.db.close();
  }
}, 30_000);

test("Endive provider fixture rejects removed Session and PaymentIntent parameters before creating any object", async () => {
  const h = await integrationFixture();
  try {
    for (const path of ["checkout/sessions", "payment_intents"]) {
      for (const includeAllowed of [false, true]) {
        const method = path === "checkout/sessions" ? "card" : "card_present";
        const body = new URLSearchParams({ "payment_method_types[0]": method });
        if (includeAllowed) body.set("allowed_payment_method_types[0]", method);
        const response = await h.fetcher("https://api.stripe.com/v1/" + path, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + h.env.MEALDECK_STRIPE_SECRET_KEY,
            "Stripe-Version": MEALDECK_STRIPE_API_VERSION,
            "Content-Type": "application/x-www-form-urlencoded",
            "Idempotency-Key": "removed-payment-parameter-fixture",
          },
          body: body.toString(),
        });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          error: {
            type: "invalid_request_error",
            ...(path === "payment_intents"
              ? { code: "payment_method_types_no_longer_supported" }
              : {}),
            param: "payment_method_types",
          },
        });
      }
    }
    expect(h.sessions.size).toBe(0);
    expect(h.intents.size).toBe(0);
    expect(h.creations.size).toBe(0);
    // These are direct fake-provider requests, not pay-handler calls. An actual
    // failed pay request may retain its already-prepared, unpaid order.
    expect((await h.db.query("select count(*)::int n from public.orders")).rows[0].n).toBe(0);
    expect((await h.db.query("select count(*)::int n from public.kds_tickets")).rows[0].n).toBe(0);
    expect(
      (await h.db.query("select count(*)::int n from mealdeck_private.receipt_jobs")).rows[0].n,
    ).toBe(0);
    expect(h.unexpectedRequests).toEqual([]);
  } finally {
    await h.db.close();
  }
}, 30_000);

test.each(["c", "g"] as const)(
  "ordinary restricted-key /%s/pay checkout recovers one previously unbound Session and preserves payment authority",
  async (checkoutPath) => {
    const h = await integrationFixture("pay.mealdeck.co.uk", false, checkoutPath);
    try {
      h.env.MEALDECK_STRIPE_SECRET_KEY = "rk_live_" + "aZ09".repeat(16);
      const quote = await h.post(
        "checkout",
        {
          action: "quote",
          fulfilment: "pickup",
          picks: [{ brandId: "skorch-burgers", itemId: h.f.ace.id, quantity: 1, selections: {} }],
          packing: { cutleryRequested: false, separateBags: false, bagCount: 1, allocations: [] },
        },
        "organiser",
      );
      successful(quote);
      const input = {
        action: "pay",
        quoteId: quote.body.quote.quoteId,
        attemptId: h.f.next(),
        reviewConfirmed: true,
      };
      // Simulate the observed provider-created, locally unbound state: the
      // provider issues its custom URL before this server has opted into it.
      h.env.MEALDECK_STRIPE_CHECKOUT_HOST = "";
      const rejectedUrl = await h.post("checkout", input, "organiser");
      expect(rejectedUrl.response.status).toBe(503);
      expect(rejectedUrl.body.error).toBe("invalid_payment_session");
      expect(rejectedUrl.body.checkoutUrl).toBeUndefined();
      expect(h.sessions.size).toBe(1);
      expect(h.intents.size).toBe(0);
      const unbound = (
        await h.db.query(
          "select order_id,session_id,session_url,attempt_id from mealdeck_private.stripe_orders",
        )
      ).rows[0];
      expect(unbound.session_id).toBeNull();
      expect(unbound.session_url).toBeNull();
      expect(unbound.attempt_id).toBe(input.attemptId);
      expect(
        (await h.db.query("select payment_status::text,paid_at from public.orders")).rows,
      ).toEqual([{ payment_status: "pending", paid_at: null }]);
      expect((await h.db.query("select count(*)::int n from public.kds_tickets")).rows[0].n).toBe(
        0,
      );
      expect(
        (await h.db.query("select count(*)::int n from mealdeck_private.receipt_jobs")).rows[0].n,
      ).toBe(0);

      h.env.MEALDECK_STRIPE_CHECKOUT_HOST = "pay.mealdeck.co.uk";
      // Continuing a receipt may regenerate the browser attempt UUID. The same
      // quote still resolves to the original order and provider idempotency key.
      const recoveryInput = { ...input, attemptId: h.f.next() };
      const paidRequest = await h.post("checkout", recoveryInput, "organiser");
      successful(paidRequest);
      expect(paidRequest.body.orderId).toBe(unbound.order_id);
      expect(new URL(paidRequest.body.checkoutUrl).hostname).toBe("pay.mealdeck.co.uk");
      expect(new URL(paidRequest.body.checkoutUrl).pathname).toStartWith(
        "/" + checkoutPath + "/pay/",
      );
      const resumed = await h.post("checkout", recoveryInput, "organiser");
      successful(resumed);
      expect(resumed.body).toEqual(paidRequest.body);
      expect(
        h.providerCalls.filter(
          (call) => call.method === "POST" && call.path === "checkout/sessions",
        ),
      ).toHaveLength(2);
      expect(
        h.providerCalls
          .filter((call) => call.method === "POST" && call.path === "checkout/sessions")
          .map((call) => call.key),
      ).toEqual(["mealdeck-order-" + unbound.order_id, "mealdeck-order-" + unbound.order_id]);
      expect(h.sessions.size).toBe(1);
      expect(h.creations.size).toBe(1);
      expect((await h.db.query("select count(*)::int n from public.orders")).rows[0].n).toBe(1);
      expect(
        (
          await h.db.query(
            "select session_url from mealdeck_private.stripe_orders where order_id=$1",
            [paidRequest.body.orderId],
          )
        ).rows[0].session_url,
      ).toBe(paidRequest.body.checkoutUrl);
      expect((await h.db.query("select count(*)::int n from public.kds_tickets")).rows[0].n).toBe(
        0,
      );

      const session = h.captureSession(paidRequest.body.checkoutUrl);
      const completedRetry = await h.post("checkout", input, "organiser");
      expect(completedRetry.response.status).toBe(409);
      expect(completedRetry.body.error).toBe("payment_confirmation_pending");
      expect(h.sessions.size).toBe(1);
      expect((await h.db.query("select count(*)::int n from public.kds_tickets")).rows[0].n).toBe(
        0,
      );

      h.deniedProviderPermissions.add("account");
      const deniedVerification = await h.webhook(session);
      expect(deniedVerification.status).toBe(503);
      expect(await deniedVerification.json()).toEqual({ error: "payment_service_unavailable" });
      expect(
        (
          await h.db.query("select payment_status::text from public.orders where id=$1", [
            paidRequest.body.orderId,
          ])
        ).rows[0].payment_status,
      ).toBe("pending");
      expect((await h.db.query("select count(*)::int n from public.kds_tickets")).rows[0].n).toBe(
        0,
      );
      expect(
        (await h.db.query("select count(*)::int n from mealdeck_private.receipt_jobs")).rows[0].n,
      ).toBe(0);
      h.deniedProviderPermissions.clear();

      h.env.MEALDECK_STRIPE_CHECKOUT_HOST = "https://wrong.invalid";
      expect((await h.webhook(session)).status).toBe(200);
      expect((await h.webhook(session)).status).toBe(200);
      const receipt = await h.post(
        "checkout",
        { action: "receipt", orderId: paidRequest.body.orderId },
        "organiser",
      );
      successful(receipt);
      expect(receipt.body.receipt.verifiedPaid).toBe(true);
      expect((await h.db.query("select count(*)::int n from public.kds_tickets")).rows[0].n).toBe(
        1,
      );
      expect(
        h.providerCalls.filter(
          (call) => call.method === "POST" && call.path === "checkout/sessions",
        ),
      ).toHaveLength(2);
      expect(h.rpcErrors.filter((error) => error.code === "PGRST202")).toEqual([]);
      expect(h.unexpectedRequests).toEqual([]);
    } finally {
      await h.db.close();
    }
  },
  30_000,
);

test.each(["separate", "organiser"])(
  "accepted ordering room with %s payment keeps named bags and releases one fully funded kitchen order",
  async (paymentMode: string) => {
    const h = await integrationFixture("pay.mealdeck.co.uk", true);
    try {
      const session = async () => {
        const response = await handleGroupOrdersRequest(
          new Request("https://mealdeck.co.uk/api/group-orders"),
          h.env,
          h.fetcher,
          () => Date.parse("2026-11-09T00:00:00Z"),
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ available: true, joinWindowSeconds: 180 });
        return response.headers.get("Set-Cookie")!.split(";")[0]!;
      };
      const ownerCookie = await session();
      const participantCookie = await session();
      const strangerCookie = await session();
      const create = {
        action: "create",
        attemptId: h.f.next(),
        name: "  Amer  ",
        inviteNames: ["Jay", "Late"],
        paymentMode,
        fulfilment: "pickup",
        cutleryRequested: true,
      };
      const early = await handleGroupOrdersRequest(
        new Request("https://mealdeck.co.uk/api/group-orders", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://mealdeck.co.uk",
            Authorization: "Bearer " + h.tokens.organiser,
            Cookie: ownerCookie,
          },
          body: JSON.stringify(create),
        }),
        h.env,
        h.fetcher,
        () => Date.parse("2026-11-08T23:59:59Z"),
      );
      expect(early.status).toBe(403);
      expect((await early.json()).error).toBe("group_ordering_not_started");
      expect(
        (await h.db.query("select count(*)::int n from mealdeck_private.ordering_rooms")).rows[0].n,
      ).toBe(0);
      const created = await h.post("group-orders", create, "organiser", ownerCookie);
      successful(created);
      expect(groupOrderResultSchema.safeParse(created.body).success).toBe(true);
      const roomId = created.body.room.roomId;
      expect(created.body.room.people[0].name).toBe("Amer");
      expect(created.body.payment).toBeNull();
      expect(created.body.inviteLinks).toHaveLength(2);
      const retry = await h.post("group-orders", create, "organiser", ownerCookie);
      successful(retry);
      expect(retry.body.room.roomId).toBe(roomId);
      expect(
        (await h.db.query("select count(*)::int n from mealdeck_private.ordering_rooms")).rows[0].n,
      ).toBe(1);

      const fragments = created.body.inviteLinks.map(
        (link: { url: string }) => new URLSearchParams(new URL(link.url).hash.slice(1)),
      );
      const invitation = {
        roomId,
        participantId: fragments[0].get("invite"),
        token: fragments[0].get("key"),
      };
      const preview = await h.post("group-orders", { action: "preview", ...invitation });
      successful(preview);
      expect(preview.body).toMatchObject({
        organiserName: "Amer",
        inviteeName: "Jay",
        joinable: true,
      });
      expect(
        (await h.post("group-orders", { action: "room", roomId }, undefined, ownerCookie)).body.room
          .joinedCount,
      ).toBe(1);
      const joined = await h.post(
        "group-orders",
        { action: "join", ...invitation, name: "Jay" },
        undefined,
        participantCookie,
      );
      successful(joined);
      expect(joined.body.room.people[0].picks).toBeUndefined();
      expect(joined.body.inviteLinks).toBeUndefined();
      expect(joined.body.room.viewer.role).toBe("participant");
      expect(
        (
          await h.post(
            "group-orders",
            { action: "join", ...invitation, name: "Takeover" },
            undefined,
            strangerCookie,
          )
        ).response.status,
      ).toBe(404);
      expect(
        (await h.post("group-orders", { action: "room", roomId }, undefined, strangerCookie))
          .response.status,
      ).toBe(404);
      expect(
        (await h.post("group-orders", { action: "close", roomId }, undefined, participantCookie))
          .response.status,
      ).toBe(403);
      expect(
        (
          await h.post(
            "group-orders",
            {
              action: "save",
              roomId,
              version: 0,
              picks: [],
              participantId: created.body.room.people[0].participantId,
            },
            undefined,
            participantCookie,
          )
        ).response.status,
      ).toBe(400);

      const choose = async (cookie: string, quantity: number) => {
        const current = await h.post("group-orders", { action: "room", roomId }, undefined, cookie);
        successful(current);
        const self = current.body.room.people.find(
          (person: { participantId: string }) =>
            person.participantId === current.body.room.viewer.participantId,
        );
        const saved = await h.post(
          "group-orders",
          {
            action: "save",
            roomId,
            version: self.version,
            picks: [{ brandId: "skorch-burgers", itemId: h.f.ace.id, quantity, selections: {} }],
          },
          undefined,
          cookie,
        );
        successful(saved);
        const person = saved.body.room.people.find(
          (entry: { participantId: string }) => entry.participantId === self.participantId,
        );
        const ready = await h.post(
          "group-orders",
          { action: "ready", roomId, version: person.version, ready: true },
          undefined,
          cookie,
        );
        successful(ready);
        return ready;
      };
      await choose(ownerCookie, 1);
      await choose(participantCookie, 2);
      let current = await h.post(
        "group-orders",
        { action: "room", roomId },
        undefined,
        ownerCookie,
      );
      expect(current.body.room.canFinalize).toBe(false);
      await h.db.query(
        "update mealdeck_private.ordering_rooms set join_deadline=clock_timestamp()-interval '1 second' where id=$1",
        [roomId],
      );
      current = await h.post("group-orders", { action: "room", roomId }, undefined, ownerCookie);
      successful(current);
      expect(current.body.room).toMatchObject({
        pendingCount: 0,
        joinedCount: 2,
        readyCount: 2,
        canFinalize: true,
      });
      expect(current.body.room.people[2].state).toBe("expired");
      expect(
        (
          await h.post(
            "group-orders",
            {
              action: "join",
              roomId,
              participantId: fragments[1].get("invite"),
              token: fragments[1].get("key"),
              name: "Late",
            },
            undefined,
            strangerCookie,
          )
        ).response.status,
      ).toBe(404);
      const freeze = {
        action: "finalize",
        roomId,
        revision: current.body.room.revision,
        attemptId: h.f.next(),
        reviewConfirmed: true,
      };
      const frozen = await h.post("group-orders", freeze, "organiser", ownerCookie);
      successful(frozen);
      const orderId = frozen.body.room.orderId;
      expect(frozen.body.room.phase).toBe("payment");
      expect(frozen.body.payment).toMatchObject({
        totalPence: 838,
        paidPence: 0,
        remainingPence: 838,
      });
      expect(
        frozen.body.payment.shares.map((share: { amountPence: number }) => share.amountPence),
      ).toEqual([279, 559]);
      expect(frozen.body.payment.bags.map((bag: { name: string }) => bag.name)).toEqual([
        "Amer",
        "Jay",
      ]);
      expect(frozen.body.payment.lines).toHaveLength(2);
      expect(
        (await h.post("group-orders", freeze, "organiser", ownerCookie)).body.room.orderId,
      ).toBe(orderId);
      expect((await h.db.query("select count(*)::int n from public.orders")).rows[0].n).toBe(1);
      const kitchenCount = async () =>
        (
          await h.db.query("select count(*)::int n from public.kds_tickets where order_id=$1", [
            orderId,
          ])
        ).rows[0].n;
      expect(await kitchenCount()).toBe(0);
      const own = await h.post(
        "group-orders",
        { action: "room", roomId },
        undefined,
        participantCookie,
      );
      successful(own);
      expect(own.body.payment.bags).toHaveLength(1);
      expect(own.body.payment.bags[0].name).toBe("Jay");
      expect(own.body.payment.shares[0].amountPence).toBe(559);
      expect(
        (await h.post("group-orders", freeze, "participant", participantCookie)).response.status,
      ).toBe(403);
      // Email verification alone is insufficient to pay; an accepted room is
      // still readable while that account completes MealDeck registration.
      const incompleteMember = await h.post(
        "group-orders",
        { action: "room", roomId },
        "staff",
        participantCookie,
      );
      successful(incompleteMember);
      expect(incompleteMember.body.payment.canPay).toBe(false);
      expect(incompleteMember.body.resumePayments).toEqual([]);
      const checkWithoutMembership = await h.post(
        "group-orders",
        { action: "reconcile", roomId },
        "staff",
        participantCookie,
      );
      successful(checkWithoutMembership);
      expect(JSON.stringify(own.body)).not.toMatch(
        /example\.invalid|tokenHash|paymentIntentId|stripeAccount|requestHash|guestId|customerId|actorHash/,
      );
      expect(JSON.stringify(own.body)).not.toContain(invitation.token);
      expect(
        (
          await h.post(
            "group-orders",
            { action: "save", roomId, version: 2, picks: [] },
            undefined,
            participantCookie,
          )
        ).response.status,
      ).toBe(409);
      expect(
        (
          await h.post(
            "group-orders",
            {
              action: "pay",
              roomId,
              attemptId: h.f.next(),
              coverRemaining: true,
              reviewConfirmed: true,
            },
            "participant",
            ownerCookie,
          )
        ).response.status,
      ).toBe(403);

      const participantAttempt = {
        action: "pay",
        roomId,
        attemptId: h.f.next(),
        coverRemaining: false,
        reviewConfirmed: true,
      };
      expect(
        (await h.post("group-orders", participantAttempt, "staff", participantCookie)).response
          .status,
      ).toBe(401);
      const participantPay = await h.post(
        "group-orders",
        participantAttempt,
        "participant",
        participantCookie,
      );
      if (paymentMode === "organiser") {
        expect(participantPay.response.status).toBe(403);
        expect(h.sessions.size).toBe(0);
      } else {
        successful(participantPay);
        expect(participantPay.body.resumePayments).toEqual([
          { attemptId: participantAttempt.attemptId, amountPence: 559, coverRemaining: false },
        ]);
        h.env.MEALDECK_SHARED_PAYMENTS_ENABLED = "false";
        const resumed = await h.post(
          "group-orders",
          participantAttempt,
          "participant",
          participantCookie,
        );
        successful(resumed);
        expect(resumed.body.checkoutUrl).toBe(participantPay.body.checkoutUrl);
        expect(h.sessions.size).toBe(1);
        h.captureSession(participantPay.body.checkoutUrl);
        const partial = await h.post(
          "group-orders",
          { action: "reconcile", roomId },
          undefined,
          ownerCookie,
        );
        successful(partial);
        expect(partial.body.payment).toMatchObject({
          paidPence: 559,
          remainingPence: 279,
          status: "partially_paid",
        });
        expect(partial.body.room.people[1].paymentState).toBe("paid");
        expect(partial.body.room.people[1].state).toBe("ready");
        expect(await kitchenCount()).toBe(0);
        h.env.MEALDECK_SHARED_PAYMENTS_ENABLED = "true";
      }
      const hostPay = await h.post(
        "group-orders",
        {
          action: "pay",
          roomId,
          attemptId: h.f.next(),
          coverRemaining: true,
          reviewConfirmed: true,
        },
        "organiser",
        ownerCookie,
      );
      successful(hostPay);
      expect(hostPay.body.resumePayments[0].amountPence).toBe(
        paymentMode === "organiser" ? 838 : 279,
      );
      for (const creation of h.creations.values()) {
        const form = new URLSearchParams(creation.form);
        expect(form.get("success_url")).toBe("https://mealdeck.co.uk/group-order?room=" + roomId);
        expect(form.get("cancel_url")).toBe(form.get("success_url"));
        expect(creation.form).not.toContain(invitation.token);
      }
      const paidSession = h.captureSession(hostPay.body.checkoutUrl);
      expect((await h.webhook(paidSession)).status).toBe(200);
      expect((await h.webhook(paidSession)).status).toBe(200);
      const paid = await h.post(
        "group-orders",
        { action: "room", roomId },
        undefined,
        participantCookie,
      );
      successful(paid);
      expect(paid.body.payment).toMatchObject({
        status: "paid",
        totalPence: 838,
        paidPence: 838,
        remainingPence: 0,
      });
      expect(
        paid.body.room.people
          .slice(0, 2)
          .map((person: { paymentState: string }) => person.paymentState),
      ).toEqual(["paid", "paid"]);
      expect(await kitchenCount()).toBe(1);
      const items = (
        await h.db.query(
          "select group_participant_name,quantity from public.order_items where order_id=$1 order by checkout_line_id",
          [orderId],
        )
      ).rows;
      expect(items).toEqual([
        { group_participant_name: "Amer", quantity: 1 },
        { group_participant_name: "Jay", quantity: 2 },
      ]);
      const receipt = await h.post("checkout", { action: "receipt", orderId }, "organiser");
      successful(receipt);
      expect(receipt.body.receipt.verifiedPaid).toBe(true);
      expect(
        receipt.body.receipt.packingPlan.bags.map((bag: { name: string }) => bag.name),
      ).toEqual(["Amer", "Jay"]);
      expect(h.rpcErrors.filter((error) => error.code === "PGRST202")).toEqual([]);
      expect(h.unexpectedRequests).toEqual([]);
    } finally {
      await h.db.close();
    }
  },
  30_000,
);

test("counter transfer to phone or cashier holds one payment through interruption and webhook replay", async () => {
  const h = await integrationFixture("pay.mealdeck.co.uk", false, "c", true);
  const { db, f, env, post } = h;
  try {
    for (const name of ["0016_counter_sessions", "0019_counter_payments"]) {
      await db.exec(
        readFileSync(new URL("../drizzle/migrations/" + name + ".sql", import.meta.url), "utf8"),
      );
    }
    const scope = { tenantId: f.tenantId, locationId: f.locationId };
    const key = f.next(),
      cookie = "__Host-md-counter=" + key;
    await db.query(
      "insert into mealdeck_private.counter_devices(tenant,location,label,actor,key_hash) values($1,$2,'Fixture',$3,sha256(convert_to($4,'UTF8')))",
      [scope.tenantId, scope.locationId, f.owner, key],
    );
    const picks = [{ brandId: "skorch-burgers", itemId: f.ace.id, quantity: 1, selections: {} }];
    const basket = JSON.stringify({ version: 1, picks });
    const base = {
      action: "quote",
      fulfilment: "pickup",
      picks,
      packing: { cutleryRequested: false, separateBags: false, bagCount: 1, allocations: [] },
    };
    const transfer = async (destination: string) => {
      const issued = await post(
        "counter",
        { action: "issue", destination, draftId: f.next(), basket },
        undefined,
        cookie,
      );
      successful(issued);
      const claimKey = f.next();
      const claim = { action: "claim", destination, token: issued.body.token, claimKey };
      const claimed = await post("counter", claim, destination === "cash" ? "staff" : undefined);
      successful(claimed);
      expect(claimed.body).toEqual({ basket, bound: true });
      expect(
        (
          await post(
            "counter",
            { ...claim, claimKey: f.next() },
            destination === "cash" ? "staff" : undefined,
          )
        ).response.ok,
      ).toBe(false);
      expect(
        (await post("counter", { action: "inspect", token: issued.body.token })).response.ok,
      ).toBe(false);
      expect(
        (await post("counter", { action: "inspect", token: issued.body.token }, "staff")).body,
      ).toEqual({ check: "claimed" });
      return claimKey;
    };
    env.MEALDECK_COUNTER_ENABLED = "true";
    const counterClaim = await transfer("phone");
    const phone = await post("checkout", { ...base, counterClaim }, "organiser");
    successful(phone);
    const binding = { quoteId: phone.body.quote.quoteId, attemptId: phone.body.attemptId };
    const pay = { action: "pay", ...binding, reviewConfirmed: true };
    const check = { action: "counter_recover", claimKey: counterClaim, ...binding };
    env.MEALDECK_STRIPE_CHECKOUT_HOST = "";
    const lost = await post("checkout", pay, "organiser");
    expect(lost.body.error).toBe("invalid_payment_session");
    expect(h.sessions.size).toBe(1);
    const interrupted = await post("checkout", check, "organiser");
    successful(interrupted);
    expect(interrupted.body.state).toBe("retry");
    expect((await post("checkout", check, "participant")).response.ok).toBe(false);
    expect((await post("checkout", { ...base, counterClaim }, "organiser")).response.ok).toBe(
      false,
    );
    env.MEALDECK_STRIPE_CHECKOUT_HOST = "pay.mealdeck.co.uk";
    const resumed = await post("checkout", pay, "organiser");
    successful(resumed);
    expect(resumed.body.orderId).toBe(interrupted.body.orderId);
    expect(h.sessions.size).toBe(1);
    expect(h.creations.size).toBe(1);
    const session = h.captureSession(resumed.body.checkoutUrl);
    expect((await post("checkout", pay, "organiser")).body.error).toBe(
      "payment_confirmation_pending",
    );
    for (let n = 0; n < 2; n++) expect((await h.webhook(session)).status).toBe(200);
    const cashKey = await transfer("cash");
    const till = {
      ...base,
      ...scope,
      customerName: "Synthetic Customer",
      customerPhone: "+447700900123",
      counter: { claimKey: cashKey },
    };
    const cash = await post("ops/cash", till, "staff");
    successful(cash);
    const pair = { ...scope, quoteId: cash.body.quote.quoteId, attemptId: cash.body.attemptId };
    const confirm = { action: "confirm", ...pair, cashReceived: true };
    expect((await post("ops/cash", confirm, "staff")).response.ok).toBe(false);
    const reserve = { action: "reserve", ...pair };
    successful(await post("ops/cash", reserve, "staff"));
    expect((await post("ops/cash", reserve, "staff")).response.ok).toBe(false);
    const recorded = await post("ops/cash", confirm, "staff");
    successful(recorded);
    const walkIn = {
      ...base,
      ...scope,
      walkInId: f.next(),
      customerName: "Synthetic Customer",
      customerPhone: "+447700900123",
    };
    const manual = await post("ops/cash", walkIn, "staff");
    successful(manual);
    expect(manual.body.attemptId).toBeTruthy();
    successful(
      await post(
        "ops/cash",
        {
          action: "reserve",
          ...scope,
          quoteId: manual.body.quote.quoteId,
          attemptId: manual.body.attemptId,
        },
        "staff",
      ),
    );
    const postedCash = {
      action: "confirm",
      ...scope,
      quoteId: manual.body.quote.quoteId,
      attemptId: manual.body.attemptId,
      cashReceived: true,
    };
    const committed = await post("ops/cash", postedCash, "staff");
    successful(committed);
    const tenderCount = async () =>
      (await db.query("select count(*)::int n from mealdeck_private.cash_orders")).rows[0].n;
    expect(await tenderCount()).toBe(2);
    expect((await post("ops/cash", walkIn, "staff")).response.ok).toBe(false);
    // A lost till response followed by a switch change must not turn the
    // same paid draft into a fresh, unbound cash collection.
    env.MEALDECK_COUNTER_ENABLED = "false";
    // An old backend must fail closed before the forward change is installed.
    const missing = await post("ops/cash", walkIn, "staff");
    expect(missing.response.status).toBe(409);
    expect(missing.body.quote).toBeUndefined();
    await db.exec("begin");
    await db.exec(
      readFileSync(
        new URL("../drizzle/migrations/0020_counter_direct_cash.sql", import.meta.url),
        "utf8",
      ),
    );
    await db.exec("commit");
    await f.ageQuotes();
    const repeated = await post("ops/cash", walkIn, "staff");
    expect(repeated.response.status).toBe(409);
    expect(repeated.body.error).toBe("counter_in_progress");
    expect((await post("ops/cash", postedCash, "staff")).body.order.orderId).toBe(
      committed.body.order.orderId,
    );
    await f.ageQuotes();
    const fresh = { ...walkIn, walkInId: f.next() };
    const direct = await post("ops/cash", fresh, "staff");
    successful(direct);
    const lock = {
      ...scope,
      action: "reserve",
      quoteId: direct.body.quote.quoteId,
      attemptId: direct.body.attemptId,
    };
    successful(await post("ops/cash", lock, "staff"));
    expect((await post("ops/cash", fresh, "staff")).response.status).toBe(409);
    env.MEALDECK_COUNTER_ENABLED = "true";
    expect((await post("ops/cash", fresh, "staff")).response.status).toBe(409);
    env.MEALDECK_COUNTER_ENABLED = "false";
    expect((await post("ops/cash", { ...lock, action: "cancel" }, "staff")).body.cancelled).toBe(
      true,
    );
    expect(await tenderCount()).toBe(2);
    expect((await post("ops/cash", till, "staff")).response.status).toBe(409);
    expect((await post("checkout", { ...base, counterClaim }, "organiser")).response.ok).toBe(
      false,
    );
    expect((await h.webhook(session)).status).toBe(200);
    expect(h.creations.size).toBe(1);
    env.MEALDECK_ONLINE_CHECKOUT_ENABLED = "false";
    env.MEALDECK_COUNTER_ENABLED = "false";
    expect((await post("ops/cash", confirm, "staff")).body.order.orderId).toBe(
      recorded.body.order.orderId,
    );
    expect((await post("checkout", check, "organiser")).body).toEqual({
      state: "receipt",
      orderId: resumed.body.orderId,
    });
    expect((await db.query("select count(*)::int n from public.kds_tickets")).rows[0].n).toBe(3);
    expect(
      (await db.query("select count(*)::int n from mealdeck_private.receipt_jobs")).rows[0].n,
    ).toBe(0);
    expect(h.unexpectedRequests).toEqual([]);
  } finally {
    await db.close();
  }
}, 30000);
