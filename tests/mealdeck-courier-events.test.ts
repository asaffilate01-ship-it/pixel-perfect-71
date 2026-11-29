import { createHash, createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  COURIER_EVENT_FUTURE_SKEW_MS,
  COURIER_EVENT_MAX_AGE_MS,
  CourierEventError,
  MAX_COURIER_EVENT_BYTES,
  courierRecoveryProviderEnabled,
  parseAuthenticatedCourierEvent,
  readCourierEventConfig,
  type CourierEventConfig,
} from "../src/lib/mealdeck-courier-events.server";

const now = Date.parse("2026-11-29T18:00:00.000Z");
const clock = () => now;
const signingKey = "synthetic_uber_webhook_signing_key_123456789";
const jetSecret = "synthetic_jet_webhook_secret_123456789012345";
const reference = "md_50000000000040008000000000000001";
const uberConfig: CourierEventConfig = {
  provider: "uber_direct",
  account: "cus_luton",
  live: true,
  signingKey,
};
const jetConfig: CourierEventConfig = {
  provider: "just_eat_go",
  account: "collect_luton",
  live: true,
  authType: "TOKEN",
  secret: jetSecret,
};
const basicConfig: CourierEventConfig = {
  provider: "just_eat_go",
  account: "collect_luton",
  live: true,
  authType: "BASIC",
  username: "mealdeck-webhook",
  secret: jetSecret,
};
const env = {
  MEALDECK_COURIER_RECOVERY_ENABLED: "true",
  MEALDECK_COURIER_RECOVERY_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_APPROVAL: "signed-off",
  MEALDECK_UBER_DIRECT_CUSTOMER_ID: "cus_luton",
  MEALDECK_UBER_DIRECT_WEBHOOK_SIGNING_KEY: signingKey,
  MEALDECK_JUST_EAT_GO_APPROVAL: "signed-off",
  MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID: "collect_luton",
  MEALDECK_JUST_EAT_GO_ENVIRONMENT: "production",
  MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY: "GBP",
  MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE: "TOKEN",
  MEALDECK_JUST_EAT_GO_WEBHOOK_SECRET: jetSecret,
  MEALDECK_COURIER_BOOKING_ENABLED: "false",
  MEALDECK_COURIER_BOOKING_APPROVAL: "unconfigured",
  MEALDECK_UBER_DIRECT_BOOKING_APPROVAL: "unconfigured",
  MEALDECK_JUST_EAT_GO_BOOKING_APPROVAL: "unconfigured",
};
function uberEvent() {
  return {
    id: "evt_delivery_status",
    kind: "event.delivery_status",
    created: "2026-11-29T17:59:58.695Z",
    customer_id: "cus_luton",
    delivery_id: "del_original_delivery",
    live_mode: true,
    status: "pickup",
    account_id: "acc_example",
    developer_id: "dev_example",
    data: {
      id: "del_original_delivery",
      kind: "delivery",
      live_mode: true,
      status: "pickup",
      quote_id: "dqt_original_quote",
      external_id: reference,
      courier: {
        name: "Private courier",
        phone_number: "+447700900123",
        location: { lat: 51.8, lng: -0.4 },
      },
      dropoff: {
        address: "Private customer address",
        name: "Private customer",
        phone_number: "+447700900124",
      },
      tracking_url: "https://provider.example.invalid/private-capability",
      fee: 500,
      currency: "gbp",
    },
  };
}
function jetEvent() {
  return {
    id: "0d6dce2a-e0ef-4155-8ff1-22ca3dbc1a43",
    type: "COURIERJOBSTATUS",
    timestamp: "2026-11-29T17:59:58.093380Z",
    data: {
      requestId: "request_original_quote",
      orderId: "original_jet_order",
      deliveryId: "separate_logistics_delivery",
      status: "DELIVERED",
      vendorOrderId: reference,
      metadata: { mealdeckReference: reference, privateContact: "private@example.invalid" },
      courier: { name: "Private courier" },
      orderTrackerURL: "https://provider.example.invalid/private-capability",
      deliveryProperties: { isReturn: false, reasonForReturn: null },
    },
  };
}
function bytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}
function uberHeaders(raw: Uint8Array, key = signingKey, header = "x-uber-signature"): Headers {
  return new Headers({ [header]: createHmac("sha256", key).update(raw).digest("hex") });
}
function jetHeaders(): Headers {
  return new Headers({ "x-api-key": jetSecret });
}
async function parseUber(value: unknown, configuration = uberConfig) {
  const raw = bytes(value);
  return parseAuthenticatedCourierEvent(raw, uberHeaders(raw), configuration, clock);
}
async function parseJet(value: unknown, configuration = jetConfig, headers = jetHeaders()) {
  return parseAuthenticatedCourierEvent(bytes(value), headers, configuration, clock);
}
async function rejects(action: Promise<unknown>, code = "invalid_courier_event", status = 400) {
  try {
    await action;
    throw new Error("Expected the event to be rejected");
  } catch (error) {
    expect(error).toBeInstanceOf(CourierEventError);
    expect(error).toMatchObject({ code, status, message: code });
  }
}

describe("separate courier recovery configuration", () => {
  test("requires explicit recovery approval but continues with new booking switches off", () => {
    for (const provider of ["uber_direct", "just_eat_go"] as const) {
      expect(courierRecoveryProviderEnabled(env, provider)).toBe(true);
      expect(readCourierEventConfig(env, provider)).not.toBeNull();
      for (const patch of [
        { MEALDECK_COURIER_RECOVERY_ENABLED: "false" },
        { MEALDECK_COURIER_RECOVERY_ENABLED: "TRUE" },
        { MEALDECK_COURIER_RECOVERY_APPROVAL: "unconfigured" },
      ]) {
        expect(courierRecoveryProviderEnabled({ ...env, ...patch }, provider)).toBe(false);
        expect(readCourierEventConfig({ ...env, ...patch }, provider)).toBeNull();
      }
    }
  });
  test("missing webhook secrets leave independently approved GET recovery possible", () => {
    const withoutSecrets = {
      ...env,
      MEALDECK_UBER_DIRECT_WEBHOOK_SIGNING_KEY: "",
      MEALDECK_JUST_EAT_GO_WEBHOOK_SECRET: "",
    };
    expect(courierRecoveryProviderEnabled(withoutSecrets, "uber_direct")).toBe(true);
    expect(courierRecoveryProviderEnabled(withoutSecrets, "just_eat_go")).toBe(true);
    expect(readCourierEventConfig(withoutSecrets, "uber_direct")).toBeNull();
    expect(readCourierEventConfig(withoutSecrets, "just_eat_go")).toBeNull();
  });
  test("does not substitute Eats OAuth client secret or marketplace authorization", () => {
    expect(
      readCourierEventConfig(
        {
          ...env,
          MEALDECK_UBER_DIRECT_WEBHOOK_SIGNING_KEY: "",
          MEALDECK_UBER_DIRECT_CLIENT_SECRET: signingKey,
        },
        "uber_direct",
      ),
    ).toBeNull();
    expect(
      readCourierEventConfig(
        {
          ...env,
          MEALDECK_JUST_EAT_GO_WEBHOOK_SECRET: "",
          MEALDECK_MARKETPLACE_JET_AUTHORIZATION_KEY: jetSecret,
        },
        "just_eat_go",
      ),
    ).toBeNull();
  });
  test("validates exact reviewed account, live UK mode and credential format", () => {
    for (const patch of [
      { MEALDECK_UBER_DIRECT_APPROVAL: "unconfigured" },
      { MEALDECK_UBER_DIRECT_CUSTOMER_ID: "https://example.invalid/" },
      { MEALDECK_UBER_DIRECT_WEBHOOK_SIGNING_KEY: "too_short" },
      { MEALDECK_UBER_DIRECT_WEBHOOK_SIGNING_KEY: signingKey + "\n" },
    ])
      expect(readCourierEventConfig({ ...env, ...patch }, "uber_direct")).toBeNull();
    for (const patch of [
      { MEALDECK_JUST_EAT_GO_APPROVAL: "unconfigured" },
      { MEALDECK_JUST_EAT_GO_COLLECT_POINT_ID: " collect_luton" },
      { MEALDECK_JUST_EAT_GO_ENVIRONMENT: "sandbox" },
      { MEALDECK_JUST_EAT_GO_ACCOUNT_CURRENCY: "EUR" },
      { MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE: "HMAC" },
      { MEALDECK_JUST_EAT_GO_WEBHOOK_SECRET: "too_short" },
      { MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE: "BASIC" },
      {
        MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE: "BASIC",
        MEALDECK_JUST_EAT_GO_WEBHOOK_USERNAME: "bad:username",
      },
    ])
      expect(readCourierEventConfig({ ...env, ...patch }, "just_eat_go")).toBeNull();
    expect(readCourierEventConfig(env, "uber_direct")).toEqual(uberConfig);
    expect(readCourierEventConfig(env, "just_eat_go")).toEqual(jetConfig);
    expect(
      readCourierEventConfig(
        {
          ...env,
          MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE: "BASIC",
          MEALDECK_JUST_EAT_GO_WEBHOOK_USERNAME: "mealdeck-webhook",
        },
        "just_eat_go",
      ),
    ).toEqual(basicConfig);
  });
});

describe("Uber Direct authenticated recovery signals", () => {
  test("retains only the original references and raw fingerprint, never status or personal data", async () => {
    const event = uberEvent(),
      raw = bytes(event);
    const signal = await parseAuthenticatedCourierEvent(raw, uberHeaders(raw), uberConfig, clock);
    expect(signal).toEqual({
      provider: "uber_direct",
      account: "cus_luton",
      live: true,
      eventId: event.id,
      eventAt: "2026-11-29T17:59:58.695Z",
      kind: "event.delivery_status",
      bodySha256: createHash("sha256").update(raw).digest("hex"),
      reference,
      quoteId: "dqt_original_quote",
      providerBookingId: "del_original_delivery",
    });
    for (const value of [
      "Private",
      "+447700",
      "provider.example",
      "pickup",
      "fee",
      "courier",
      "dropoff",
    ]) {
      expect(JSON.stringify(signal)).not.toContain(value);
    }
  });
  test("authenticates unchanged Unicode escapes and a sliced raw-byte view", async () => {
    const original = JSON.stringify(uberEvent()).replace(
      "Private customer",
      "Private \\u0026 customer",
    );
    const raw = new TextEncoder().encode(original);
    const buffer = new Uint8Array(raw.length + 10);
    buffer.set(raw, 5);
    const slice = buffer.subarray(5, raw.length + 5);
    const signal = await parseAuthenticatedCourierEvent(slice, uberHeaders(raw), uberConfig, clock);
    expect(signal?.bodySha256).toBe(createHash("sha256").update(raw).digest("hex"));
    const parsedThenReserialized = bytes(JSON.parse(original));
    await rejects(
      parseAuthenticatedCourierEvent(raw, uberHeaders(parsedThenReserialized), uberConfig, clock),
      "courier_event_not_authorised",
      401,
    );
  });
  test("accepts each documented signature alias but rejects conflicting or duplicate headers", async () => {
    const raw = bytes(uberEvent());
    expect(
      await parseAuthenticatedCourierEvent(
        raw,
        uberHeaders(raw, signingKey, "x-postmates-signature"),
        uberConfig,
        clock,
      ),
    ).not.toBeNull();
    const headers = uberHeaders(raw);
    headers.set("x-postmates-signature", headers.get("x-uber-signature")!.toUpperCase());
    expect(await parseAuthenticatedCourierEvent(raw, headers, uberConfig, clock)).not.toBeNull();
    headers.set("x-postmates-signature", "a".repeat(64));
    await rejects(
      parseAuthenticatedCourierEvent(raw, headers, uberConfig, clock),
      "courier_event_not_authorised",
      401,
    );
    const duplicates = uberHeaders(raw);
    duplicates.append("x-uber-signature", duplicates.get("x-uber-signature")!);
    await rejects(
      parseAuthenticatedCourierEvent(raw, duplicates, uberConfig, clock),
      "courier_event_not_authorised",
      401,
    );
  });
  test("rejects missing, wrong, nonhex and malformed signatures before JSON interpretation", async () => {
    const raw = new TextEncoder().encode("not JSON");
    for (const headers of [
      new Headers(),
      new Headers({ "x-uber-signature": "not hex" }),
      new Headers({ "x-uber-signature": "a".repeat(63) }),
      uberHeaders(raw, "a different webhook signing key value"),
      new Headers({ "x-api-key": signingKey }),
    ])
      await rejects(
        parseAuthenticatedCourierEvent(raw, headers, uberConfig, clock),
        "courier_event_not_authorised",
        401,
      );
    await rejects(parseAuthenticatedCourierEvent(raw, uberHeaders(raw), uberConfig, clock));
  });
  test("rejects substituted customer, mode, order, quote or original attempt", async () => {
    const event = uberEvent();
    const badEvents: unknown[] = [
      { ...event, customer_id: "cus_other" },
      { ...event, live_mode: false },
      { ...event, live_mode: "true" },
      { ...event, data: { ...event.data, live_mode: false } },
      { ...event, delivery_id: "del_different" },
      { ...event, data: { ...event.data, id: "del_different" } },
      { ...event, delivery_id: "ret_return_job", data: { ...event.data, id: "ret_return_job" } },
      { ...event, data: { ...event.data, kind: "quote" } },
      { ...event, data: { ...event.data, quote_id: "https://example.invalid/" } },
      { ...event, data: { ...event.data, external_id: "another-system-order" } },
      { ...event, data: { ...event.data, external_id: reference + "\n" } },
      { ...event, data: { ...event.data, status: "delivered" } },
      { ...event, id: "https://example.invalid/event" },
      { ...event, data: [] },
    ];
    for (const body of badEvents) await rejects(parseUber(body));
  });
  test("supports a UUID customer ID by exact configuration rather than assuming a cus_ prefix", async () => {
    const account = "fb109f30-d2f0-5447-a0fa-884a44394a11";
    expect(
      (await parseUber({ ...uberEvent(), customer_id: account }, { ...uberConfig, account }))
        ?.account,
    ).toBe(account);
  });
  test("ignores authenticated courier location/refund types without granting status authority", async () => {
    for (const kind of ["event.courier_update", "event.refund", "direct.organization"]) {
      expect(await parseUber({ ...uberEvent(), kind })).toBeNull();
    }
    const raw = bytes({ kind: "event.courier_update" });
    await rejects(
      parseAuthenticatedCourierEvent(raw, new Headers(), uberConfig, clock),
      "courier_event_not_authorised",
      401,
    );
  });
  test("a returned notification still identifies the original forward delivery only", async () => {
    const event = uberEvent();
    const signal = await parseUber({
      ...event,
      status: "returned",
      data: {
        ...event.data,
        status: "returned",
        related_deliveries: [{ id: "ret_other", relationship: "returned" }],
      },
    });
    expect(signal?.providerBookingId).toBe("del_original_delivery");
    expect(signal).not.toHaveProperty("status");
  });
});

describe("Just Eat Go authenticated recovery signals", () => {
  test("uses original request and order IDs, strips logistics ID, status, courier and metadata PII", async () => {
    const event = jetEvent(),
      raw = bytes(event);
    const signal = await parseJet(event);
    expect(signal).toEqual({
      provider: "just_eat_go",
      account: "collect_luton",
      live: true,
      eventId: event.id,
      eventAt: "2026-11-29T17:59:58.093Z",
      kind: "COURIERJOBSTATUS",
      bodySha256: createHash("sha256").update(raw).digest("hex"),
      reference,
      quoteId: "request_original_quote",
      providerBookingId: "original_jet_order",
    });
    for (const value of [
      "DELIVERED",
      "separate_logistics_delivery",
      "private@example",
      "Private courier",
      "provider.example",
      "vendorOrderId",
    ]) {
      expect(JSON.stringify(signal)).not.toContain(value);
    }
  });
  test("supports configured Basic auth without treating an API bearer token as webhook authentication", async () => {
    const headers = new Headers({
      Authorization: "Basic " + Buffer.from("mealdeck-webhook:" + jetSecret).toString("base64"),
    });
    expect(await parseJet(jetEvent(), basicConfig, headers)).not.toBeNull();
    for (const authorization of [
      "Bearer " + jetSecret,
      "Basic " + jetSecret,
      "Basic " + Buffer.from("someone-else:" + jetSecret).toString("base64"),
      headers.get("authorization")! + "=",
    ]) {
      await rejects(
        parseJet(jetEvent(), basicConfig, new Headers({ authorization })),
        "courier_event_not_authorised",
        401,
      );
    }
    await rejects(parseJet(jetEvent(), basicConfig), "courier_event_not_authorised", 401);
    await rejects(parseJet(jetEvent(), jetConfig, headers), "courier_event_not_authorised", 401);
  });
  test("rejects wrong, duplicated or ambiguous credential headers", async () => {
    const duplicate = jetHeaders();
    duplicate.append("x-api-key", jetSecret);
    const both = jetHeaders();
    both.set(
      "authorization",
      "Basic " + Buffer.from("mealdeck-webhook:" + jetSecret).toString("base64"),
    );
    for (const headers of [
      new Headers(),
      new Headers({ "x-api-key": jetSecret + "x" }),
      duplicate,
      both,
    ]) {
      await rejects(parseJet(jetEvent(), jetConfig, headers), "courier_event_not_authorised", 401);
    }
    await rejects(parseJet(jetEvent(), basicConfig, both), "courier_event_not_authorised", 401);
  });
  test("delivery-created and cancellation events can request GET without inventing a booking ID", async () => {
    for (const type of ["DELIVERYCREATED", "CANCELJOBSTATUS", "DELIVERYREJECTED"]) {
      const event = {
        id: jetEvent().id,
        type,
        timestamp: jetEvent().timestamp,
        data: { requestId: "request_original_quote", deliveryId: "not_an_order_id", status: true },
      };
      const signal = await parseJet(event);
      expect(signal).toMatchObject({
        kind: type,
        quoteId: "request_original_quote",
        providerBookingId: null,
        reference: null,
      });
      expect(signal).not.toHaveProperty("status");
    }
  });
  test("omitted/null metadata is not invented, but supplied malformed identity is rejected", async () => {
    const event = jetEvent();
    expect(
      (await parseJet({ ...event, data: { ...event.data, metadata: null } }))?.reference,
    ).toBeNull();
    for (const patch of [
      { requestId: "" },
      { requestId: "request\nwrong" },
      { requestId: "https://provider.example/" },
      { orderId: [] },
      { metadata: [] },
      { metadata: "opaque" },
      { metadata: { mealdeckReference: "wrong-system" } },
      { metadata: { mealdeckReference: null } },
    ])
      await rejects(parseJet({ ...event, data: { ...event.data, ...patch } }));
    await rejects(parseJet({ ...event, id: "not-a-uuid" }));
  });
  test("return-job notifications only enqueue original-request recovery and cannot mark delivery", async () => {
    const event = jetEvent();
    const result = await parseJet({
      ...event,
      data: { ...event.data, deliveryId: "new-return-job", deliveryProperties: { isReturn: true } },
    });
    expect(result?.quoteId).toBe("request_original_quote");
    expect(result?.providerBookingId).toBe("original_jet_order");
    expect(result).not.toHaveProperty("status");
    expect(result).not.toHaveProperty("deliveryProperties");
  });
  test("ignores authenticated high-frequency ETA, location and proof notifications", async () => {
    for (const type of [
      "COURIERCOLLECTIONTIME",
      "COURIERDELIVERYTIME",
      "COURIERLOCATION",
      "PROOFOFDELIVERY",
      "PROOFOFDELIVERY_PICTURE",
    ]) {
      expect(await parseJet({ ...jetEvent(), type })).toBeNull();
    }
  });
});

describe("bounded notification admission", () => {
  test("allows delayed retries within 24 hours and five-minute future skew with exact boundaries", async () => {
    for (const ms of [
      now - COURIER_EVENT_MAX_AGE_MS,
      now - 60 * 60_000,
      now + COURIER_EVENT_FUTURE_SKEW_MS,
    ]) {
      const at = new Date(ms).toISOString();
      expect((await parseUber({ ...uberEvent(), created: at }))?.eventAt).toBe(at);
      expect((await parseJet({ ...jetEvent(), timestamp: at }))?.eventAt).toBe(at);
    }
    for (const ms of [now - COURIER_EVENT_MAX_AGE_MS - 1, now + COURIER_EVENT_FUTURE_SKEW_MS + 1]) {
      await rejects(parseUber({ ...uberEvent(), created: new Date(ms).toISOString() }));
      await rejects(parseJet({ ...jetEvent(), timestamp: new Date(ms).toISOString() }));
    }
  });
  test("uses documented ISO strings with offsets and rejects fabricated numeric timestamps", async () => {
    expect(
      (await parseJet({ ...jetEvent(), timestamp: "2026-11-29T18:59:58.093380+01:00" }))?.eventAt,
    ).toBe("2026-11-29T17:59:58.093Z");
    for (const at of [now, now / 1000, "not a timestamp", "2026-11-29T17:59:58", null, true]) {
      await rejects(parseJet({ ...jetEvent(), timestamp: at }));
      await rejects(parseUber({ ...uberEvent(), created: at }));
    }
  });
  test("requires a nonempty bounded valid UTF-8 object, after verifying credentials", async () => {
    await rejects(parseAuthenticatedCourierEvent(new Uint8Array(), jetHeaders(), jetConfig, clock));
    await rejects(
      parseAuthenticatedCourierEvent(
        new Uint8Array(MAX_COURIER_EVENT_BYTES + 1),
        jetHeaders(),
        jetConfig,
        clock,
      ),
      "courier_event_too_large",
      413,
    );
    for (const raw of [
      new Uint8Array([0xc3, 0x28]),
      bytes(null),
      bytes([]),
      bytes("string"),
      bytes({ type: {} }),
    ]) {
      await rejects(parseAuthenticatedCourierEvent(raw, jetHeaders(), jetConfig, clock));
    }
    const event = uberEvent();
    const prefix = JSON.stringify({ ...event, padding: "" });
    const exact = new TextEncoder().encode(
      JSON.stringify({
        ...event,
        padding: "x".repeat(MAX_COURIER_EVENT_BYTES - new TextEncoder().encode(prefix).byteLength),
      }),
    );
    expect(exact.byteLength).toBe(MAX_COURIER_EVENT_BYTES);
    expect(
      await parseAuthenticatedCourierEvent(exact, uberHeaders(exact), uberConfig, clock),
    ).not.toBeNull();
  });
  test("preserves event identity and raw digest for durable replay/collision checks", async () => {
    const first = await parseUber(uberEvent()),
      duplicate = await parseUber(uberEvent());
    expect(duplicate).toEqual(first);
    const changed = await parseUber({ ...uberEvent(), account_id: "acc_changed" });
    expect(changed?.eventId).toBe(first?.eventId);
    expect(changed?.bodySha256).not.toBe(first?.bodySha256);
  });
  test("rejects unvalidated runtime config and never includes credentials in errors", async () => {
    const raw = bytes(uberEvent());
    for (const config of [
      { ...uberConfig, signingKey: "short" },
      { ...uberConfig, live: false },
      { ...uberConfig, account: "other account" },
      { ...uberConfig, extraSecret: "unexpected" },
    ]) {
      await rejects(
        parseAuthenticatedCourierEvent(raw, uberHeaders(raw), config as CourierEventConfig, clock),
        "courier_events_unavailable",
        503,
      );
    }
  });
});
