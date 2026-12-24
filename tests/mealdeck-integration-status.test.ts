import { describe, expect, test } from "bun:test";
import { handleIntegrationStatusRequest } from "../src/lib/mealdeck-integration-status.server";
import { integrationStatusSchema } from "../src/lib/mealdeck-integration-status";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";
import {
  readMealDeckStripeConfig,
  readMealDeckStripeSettingIssues,
  StripeProviderHttpProblem,
} from "../src/lib/mealdeck-stripe.server";

const uid = (n: number) => "40000000-0000-4000-8000-" + String(n).padStart(12, "0");
const token = "fixture-staff-access-token-123456789";
const env = {
  MEALDECK_SUPABASE_URL: "https://integrationfixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_integration_fixture_public",
  MEALDECK_CHECKOUT_SERVER_KEY: "sb_secret_integration_fixture_server",
  MEALDECK_TENANT_ID: uid(1),
  MEALDECK_LUTON_LOCATION_ID: uid(2),
  MEALDECK_STRIPE_SECRET_KEY: "sk_test_" + "a".repeat(32),
  MEALDECK_STRIPE_WEBHOOK_SECRET: "whsec_" + "b".repeat(32),
  MEALDECK_STRIPE_ACCOUNT_ID: "acct_fixture",
  MEALDECK_STRIPE_MODE: "test",
  MEALDECK_CHECKOUT_INTEGRATION_APPROVED: "signed-off",
  MEALDECK_ONLINE_CHECKOUT_ENABLED: "true",
  MEALDECK_SHARED_PAYMENTS_ENABLED: "true",
  MEALDECK_GROUP_LINK_SECRET: "c".repeat(43),
  MEALDECK_TERMINAL_ENABLED: "true",
  MEALDECK_TERMINAL_INTEGRATION_APPROVED: "signed-off",
  MEALDECK_STRIPE_TERMINAL_LOCATION_ID: "tml_fixture",
  MEALDECK_STRIPE_CHECKOUT_HOST: "pay.mealdeck.co.uk",
};
function request(
  overrides: {
    origin?: string;
    authorization?: string;
    tenantId?: string;
    locationId?: string;
    extra?: object;
    method?: string;
  } = {},
) {
  return new Request("https://mealdeck.co.uk/api/ops/integrations", {
    method: overrides.method ?? "POST",
    headers: {
      Origin: overrides.origin ?? "https://mealdeck.co.uk",
      "Content-Type": "application/json",
      Authorization: overrides.authorization ?? "Bearer " + token,
    },
    ...(overrides.method === "GET"
      ? {}
      : {
          body: JSON.stringify({
            action: "status",
            tenantId: overrides.tenantId ?? uid(1),
            locationId: overrides.locationId ?? uid(2),
            ...overrides.extra,
          }),
        }),
  });
}
function fixture() {
  const calls: { host: string; path: string; method: string; body: string }[] = [];
  const state = {
    verified: true,
    anonymous: false,
    role: "owner",
    accessLocation: null as string | null,
    accessTenant: uid(1),
    denied: false,
    accountId: "acct_fixture",
    charges: true,
    country: "GB",
    locationMode: false,
    kitchenOpen: true,
    locationFails: false,
    accountFails: false,
    accountPermissionDenied: false,
    accountResponse: null as Response | null,
    accountException: null as Error | null,
    locationResponse: null as Response | null,
    mfa: false,
    marketplaceError: null as { code: string; message: string } | null,
  };
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const path = url.pathname;
    const headers = new Headers(init?.headers);
    calls.push({
      host: url.hostname,
      path,
      method: init?.method ?? "GET",
      body: String(init?.body ?? ""),
    });
    if (path === "/auth/v1/user")
      return state.verified
        ? Response.json({
            id: uid(3),
            email: "owner@example.invalid",
            email_confirmed_at: "2026-11-01T12:00:00Z",
            is_anonymous: state.anonymous,
            factors: state.mfa ? [{ id: uid(6), factor_type: "totp", status: "verified" }] : [],
            user_metadata: { role: "owner", tenant_id: uid(1) },
          })
        : Response.json({ message: "Invalid token" }, { status: 401 });
    if (path === "/rest/v1/rpc/mealdeck_ops_my_access") {
      expect(headers.get("Authorization")).toBe("Bearer " + token);
      return Response.json([
        { tenant_id: state.accessTenant, location_id: state.accessLocation, role: state.role },
      ]);
    }
    if (path === "/rest/v1/rpc/mealdeck_ops_checkout_settings") {
      expect(headers.get("Authorization")).toBe("Bearer " + token);
      expect(JSON.parse(String(init?.body))).toEqual({ p_tenant: uid(1), p_location: uid(2) });
      return state.denied
        ? Response.json({ message: "mealdeck_ops_forbidden" }, { status: 403 })
        : Response.json({ enabled: true });
    }
    if (path === "/rest/v1/rpc/mealdeck_online_checkout_status")
      return Response.json({
        channelOpen: state.kitchenOpen,
        guestCheckoutEligible: true,
        kitchen: { state: state.kitchenOpen ? "online" : "closed", collectionEstimateMinutes: 25 },
        openingOffer: {
          status: "active",
          startsAt: "2026-11-06T15:00:00Z",
          endsAt: "2026-11-08T23:00:00Z",
          timezone: "Europe/London",
          serverNow: "2026-11-06T16:00:00Z",
        },
      });
    if (path === "/rest/v1/rpc/mealdeck_ops_marketplace_board") {
      expect(headers.get("Authorization")).toBe("Bearer " + token);
      expect(JSON.parse(String(init?.body))).toEqual({ p_tenant: uid(1), p_location: uid(2) });
      return state.marketplaceError
        ? Response.json(state.marketplaceError, { status: 403 })
        : Response.json({
            version: 1,
            tenant_id: uid(1),
            location_id: uid(2),
            server_time: new Date().toISOString(),
            connections_limited: false,
            connections: [],
            orders: [{ private_note: "This customer note must not leave the board response" }],
          });
    }
    if (url.hostname === "api.stripe.com") {
      expect(init?.method).toBe("GET");
      if (path === "/v1/account") {
        if (state.accountResponse) return state.accountResponse;
        if (state.accountException) throw state.accountException;
        if (state.accountPermissionDenied)
          return Response.json(
            { error: { message: "Permission denied for " + headers.get("Authorization") } },
            { status: 403 },
          );
        if (state.accountFails)
          throw new Error("fixture account read unavailable: " + env.MEALDECK_STRIPE_SECRET_KEY);
        return Response.json({
          id: state.accountId,
          charges_enabled: state.charges,
          country: state.country,
        });
      }
      if (path === "/v1/terminal/locations/tml_fixture") {
        if (state.locationResponse) return state.locationResponse;
        if (state.locationFails) throw new Error("fixture location read unavailable");
        return Response.json({
          id: "tml_fixture",
          livemode: state.locationMode,
          address: { country: "GB" },
        });
      }
    }
    throw new Error("Unexpected request: " + url.href);
  }) as typeof fetch;
  return { fetcher, calls, state };
}
async function inspect(f: ReturnType<typeof fixture>, settings: MealDeckRuntimeEnv = env) {
  const response = await handleIntegrationStatusRequest(request(), settings, f.fetcher);
  expect(response.status).toBe(200);
  const report = integrationStatusSchema.parse(await response.json());
  const check = (id: string) => report.checks.find((row) => row.id === id)!;
  return { response, report, check };
}
describe("private payment and email setup checks", () => {
  test("standard and restricted server keys retain the same credential, trim, length and mode contracts", async () => {
    for (const family of ["sk", "rk"])
      for (const mode of ["test", "live"]) {
        for (const length of [16, 32, 512]) {
          const key = `${family}_${mode}_${"aZ09".repeat(length / 4)}`;
          const runtime = {
            ...env,
            MEALDECK_STRIPE_SECRET_KEY: ` \t${key}\n`,
            MEALDECK_STRIPE_MODE: mode,
          };
          expect(readMealDeckStripeSettingIssues(runtime)).toEqual([]);
          expect(readMealDeckStripeConfig(runtime)).toMatchObject({
            secretKey: key,
            webhookSecret: env.MEALDECK_STRIPE_WEBHOOK_SECRET,
            accountId: env.MEALDECK_STRIPE_ACCOUNT_ID,
            livemode: mode === "live",
          });
        }
        const key = `${family}_${mode}_${"aZ09".repeat(8)}`;
        const f = fixture();
        f.state.locationMode = mode === "live";
        const { report, check } = await inspect(f, {
          ...env,
          MEALDECK_STRIPE_SECRET_KEY: key,
          MEALDECK_STRIPE_MODE: mode,
        });
        expect(check("stripe").state).toBe("checked");
        expect(check("stripe").settings).toEqual([]);
        expect(report.mode).toBe(mode);
        expect(report.acceptingOnlineOrders).toBe(mode === "live");
        expect(JSON.stringify(report)).not.toContain(key);
      }
  });
  test("both server key families reject malformed values and either cross-mode pairing", () => {
    for (const family of ["sk", "rk"])
      for (const mode of ["test", "live"]) {
        const prefix = `${family}_${mode}_`;
        for (const key of [
          prefix,
          prefix + "a".repeat(15),
          prefix + "a".repeat(513),
          prefix + "a".repeat(16) + "_extra",
          prefix + "a".repeat(16) + "-extra",
          prefix + "a".repeat(16) + " internal whitespace",
          prefix + "a".repeat(16) + "\nsecondline",
          `"${prefix}${"a".repeat(32)}"`,
          `${family.toUpperCase()}_${mode}_${"a".repeat(32)}`,
          `${family}_${mode.toUpperCase()}_${"a".repeat(32)}`,
          `pk_${mode}_${"a".repeat(32)}`,
        ]) {
          const runtime = { ...env, MEALDECK_STRIPE_SECRET_KEY: key, MEALDECK_STRIPE_MODE: mode };
          expect(readMealDeckStripeConfig(runtime)).toBeNull();
          expect(readMealDeckStripeSettingIssues(runtime)).toEqual([
            { setting: "MEALDECK_STRIPE_SECRET_KEY", status: "invalid" },
          ]);
        }
        const mismatch = {
          ...env,
          MEALDECK_STRIPE_SECRET_KEY: prefix + "a".repeat(32),
          MEALDECK_STRIPE_MODE: mode === "live" ? "test" : "live",
        };
        expect(readMealDeckStripeConfig(mismatch)).toBeNull();
        expect(readMealDeckStripeSettingIssues(mismatch)).toEqual([
          { setting: "MEALDECK_STRIPE_SECRET_KEY", status: "mode_mismatch" },
          { setting: "MEALDECK_STRIPE_MODE", status: "mode_mismatch" },
        ]);
      }
  });
  test("restricted-key permission rejection remains unavailable and redacts the provider response", async () => {
    const key = "rk_live_" + "aZ09".repeat(16);
    const f = fixture();
    f.state.accountPermissionDenied = true;
    const { report, check } = await inspect(f, {
      ...env,
      MEALDECK_STRIPE_SECRET_KEY: key,
      MEALDECK_STRIPE_MODE: "live",
    });
    expect(check("stripe").state).toBe("needs_setup");
    expect(check("stripe").detail).toContain("denied the account read (HTTP 403)");
    expect(check("stripe").settings).toEqual(["MEALDECK_STRIPE_SECRET_KEY"]);
    expect(report.acceptingOnlineOrders).toBe(false);
    expect(JSON.stringify(report)).not.toContain(key);
    expect(JSON.stringify(report)).not.toContain("Permission denied for");
    expect(f.calls.filter((call) => call.host === "api.stripe.com")).toEqual([
      { host: "api.stripe.com", path: "/v1/account", method: "GET", body: "" },
    ]);
  });
  test("owner diagnostics distinguish rejected credentials, denied access and other HTTP failures without reading error bodies", async () => {
    for (const [status, detail, settings] of [
      [401, "rejected the server credential (HTTP 401)", ["MEALDECK_STRIPE_SECRET_KEY"]],
      [403, "denied the account read (HTTP 403)", ["MEALDECK_STRIPE_SECRET_KEY"]],
      [400, "Stripe returned HTTP 400", []],
      [404, "Stripe returned HTTP 404", []],
      [429, "Stripe returned HTTP 429", []],
      [500, "Stripe returned HTTP 500", []],
      [503, "Stripe returned HTTP 503", []],
    ] as const) {
      const f = fixture();
      const providerResponse = Response.json(
        {
          error: {
            message: `private_provider_error ${env.MEALDECK_STRIPE_SECRET_KEY} acct_privateMerchant https://private.invalid/request`,
          },
        },
        { status, headers: { "Request-Id": "private_request_identifier" } },
      );
      f.state.accountResponse = providerResponse;
      const { report, check } = await inspect(f);
      expect(check("stripe").state).toBe("needs_setup");
      expect(check("stripe").detail).toContain(detail);
      expect(check("stripe").settings).toEqual(settings);
      expect(report.acceptingOnlineOrders).toBe(false);
      expect(providerResponse.bodyUsed).toBe(false);
      for (const hidden of [
        env.MEALDECK_STRIPE_SECRET_KEY,
        env.MEALDECK_STRIPE_ACCOUNT_ID,
        "private_provider_error",
        "acct_privateMerchant",
        "private.invalid",
        "private_request_identifier",
        "providerStatus",
      ])
        expect(JSON.stringify(report)).not.toContain(hidden);
      expect(f.calls.filter((call) => call.host === "api.stripe.com")).toEqual([
        { host: "api.stripe.com", path: "/v1/account", method: "GET", body: "" },
      ]);
    }
  });
  test("invalid or unbounded provider status metadata never enters owner-facing text", async () => {
    for (const status of [0, -1, 299, 401.5, 600, Number.NaN, Number.POSITIVE_INFINITY]) {
      const f = fixture();
      f.state.accountException = new StripeProviderHttpProblem(status);
      const { report, check } = await inspect(f);
      expect(check("stripe").detail).toBe(
        "Stripe returned an unsuccessful HTTP response to the account check. Retry the check; account readiness is not confirmed.",
      );
      expect(check("stripe").settings).toEqual([]);
      expect(report.acceptingOnlineOrders).toBe(false);
    }
  });
  test("network and timeout failures give fixed retry guidance without raw error details", async () => {
    for (const error of [
      new TypeError(
        `private_network_error ${env.MEALDECK_STRIPE_SECRET_KEY} https://private.invalid/request`,
      ),
      new DOMException(`private_timeout_error ${env.MEALDECK_STRIPE_ACCOUNT_ID}`, "TimeoutError"),
    ]) {
      const f = fixture();
      f.state.accountException = error;
      const { report, check } = await inspect(f);
      expect(check("stripe").detail).toContain("request failed or timed out");
      expect(check("stripe").settings).toEqual([]);
      expect(report.acceptingOnlineOrders).toBe(false);
      for (const hidden of [
        error.message,
        env.MEALDECK_STRIPE_SECRET_KEY,
        env.MEALDECK_STRIPE_ACCOUNT_ID,
        "private.invalid",
      ])
        expect(JSON.stringify(report)).not.toContain(hidden);
      expect(f.calls.filter((call) => call.host === "api.stripe.com")).toHaveLength(1);
    }
  });
  test("invalid JSON and malformed account fields cannot be mistaken for a matching charge-enabled merchant", async () => {
    const malformed = [
      new Response(`{invalid_json_${env.MEALDECK_STRIPE_SECRET_KEY}`, { status: 200 }),
      ...[
        null,
        [],
        {},
        { id: env.MEALDECK_STRIPE_ACCOUNT_ID },
        { id: 123, charges_enabled: true },
        { id: "invalid_private_account", charges_enabled: true },
        { id: env.MEALDECK_STRIPE_ACCOUNT_ID, charges_enabled: "true" },
        { id: env.MEALDECK_STRIPE_ACCOUNT_ID, charges_enabled: null },
      ].map((value) => Response.json(value)),
    ];
    for (const accountResponse of malformed) {
      const f = fixture();
      f.state.accountResponse = accountResponse;
      const { report, check } = await inspect(f);
      expect(check("stripe").detail).toContain("account response that could not be validated");
      expect(check("stripe").settings).toEqual([]);
      expect(report.acceptingOnlineOrders).toBe(false);
      for (const hidden of [
        env.MEALDECK_STRIPE_SECRET_KEY,
        env.MEALDECK_STRIPE_ACCOUNT_ID,
        "invalid_private_account",
        "invalid_json",
      ])
        expect(JSON.stringify(report)).not.toContain(hidden);
      expect(f.calls.filter((call) => call.host === "api.stripe.com")).toHaveLength(1);
    }
  });
  test("public acceptance requires live mode while sandbox diagnostics remain readable", async () => {
    const f = fixture();
    expect((await inspect(f)).report.acceptingOnlineOrders).toBe(false);
    f.state.locationMode = true;
    const live = {
      ...env,
      MEALDECK_STRIPE_MODE: "live",
      MEALDECK_STRIPE_SECRET_KEY: "sk_live_" + "a".repeat(32),
    };
    expect((await inspect(f, live)).report.acceptingOnlineOrders).toBe(true);
    expect(
      (await inspect(f, { ...live, MEALDECK_CHECKOUT_INTEGRATION_APPROVED: "" })).report
        .acceptingOnlineOrders,
    ).toBe(false);
  });
  test("rejects cross-site, oversized, unknown, unauthenticated and wrong-kitchen requests before provider inspection", async () => {
    for (const [req, status] of [
      [request({ origin: "https://other.invalid" }), 403],
      [request({ authorization: "" }), 401],
      [request({ tenantId: uid(8) }), 403],
      [request({ locationId: uid(9) }), 403],
      [request({ extra: { accountId: "acct_other" } }), 400],
      [request({ extra: { padding: "x".repeat(5000) } }), 413],
      [request({ method: "GET" }), 405],
    ] as const) {
      const f = fixture();
      const response = await handleIntegrationStatusRequest(req, env, f.fetcher);
      expect(response.status).toBe(status);
      expect(f.calls.some((call) => call.host === "api.stripe.com")).toBe(false);
      expect(f.calls.some((call) => call.path.endsWith("mealdeck_ops_marketplace_board"))).toBe(
        false,
      );
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      expect(await response.text()).not.toContain("MEALDECK_STRIPE_SECRET_KEY");
    }
  });
  test("server identity, current owner/admin role, exact scope and database denials control access", async () => {
    for (const change of [
      { verified: false },
      { anonymous: true },
      { role: "finance" },
      { role: "kitchen" },
      { accessTenant: uid(8) },
      { accessLocation: uid(9) },
      { denied: true },
      { mfa: true },
    ]) {
      const f = fixture();
      Object.assign(f.state, change);
      f.state.accountResponse = new Response("private_provider_body", { status: 401 });
      const response = await handleIntegrationStatusRequest(request(), env, f.fetcher);
      expect(response.status).toBe("verified" in change || "anonymous" in change ? 401 : 403);
      expect(f.calls.some((call) => call.host === "api.stripe.com")).toBe(false);
      expect(f.calls.some((call) => call.path.endsWith("mealdeck_ops_marketplace_board"))).toBe(
        false,
      );
      expect(await response.text()).not.toMatch(
        /MEALDECK_STRIPE_SECRET_KEY|Stripe rejected|private_provider_body/,
      );
      expect(f.state.accountResponse.bodyUsed).toBe(false);
    }
  });
  test("returns a scoped report without any credential, payment creation, email send or financial write", async () => {
    const f = fixture();
    const { response, report, check } = await inspect(f);
    expect(report.acceptingOnlineOrders).toBe(false);
    expect(check("stripe").state).toBe("checked");
    expect(check("terminal").state).toBe("configured");
    expect(check("domain").state).toBe("unverified");
    expect(check("email").state).toBe("unverified");
    expect(response.headers.get("Vary")).toContain("Authorization");
    const text = JSON.stringify(report);
    for (const secret of [
      env.MEALDECK_STRIPE_SECRET_KEY,
      env.MEALDECK_STRIPE_WEBHOOK_SECRET,
      env.MEALDECK_CHECKOUT_SERVER_KEY,
      env.MEALDECK_GROUP_LINK_SECRET,
      token,
    ])
      expect(text).not.toContain(secret);
    expect(
      f.calls
        .filter((call) => call.method !== "GET")
        .every((call) =>
          [
            "/rest/v1/rpc/mealdeck_ops_my_access",
            "/rest/v1/rpc/mealdeck_ops_checkout_settings",
            "/rest/v1/rpc/mealdeck_online_checkout_status",
            "/rest/v1/rpc/mealdeck_ops_marketplace_board",
          ].includes(call.path),
        ),
    ).toBe(true);
    expect(
      f.calls.every((call) =>
        ["integrationfixture.supabase.co", "api.stripe.com"].includes(call.host),
      ),
    ).toBe(true);
  });
  test("a missing checkout service key can be diagnosed by an authorised owner without using it to authorise", async () => {
    const { check, report } = await inspect(fixture(), {
      ...env,
      MEALDECK_CHECKOUT_SERVER_KEY: undefined,
    });
    expect(check("database").state).toBe("checked");
    expect(check("checkout").state).toBe("needs_setup");
    expect(check("checkout").settings).toEqual(["MEALDECK_CHECKOUT_SERVER_KEY"]);
    expect(check("checkout").detail).toContain("MEALDECK_CHECKOUT_SERVER_KEY: missing or invalid");
    expect(report.acceptingOnlineOrders).toBe(false);
  });
  test("only the missing Stripe setting is listed after owner authorisation", async () => {
    for (const setting of [
      "MEALDECK_STRIPE_SECRET_KEY",
      "MEALDECK_STRIPE_WEBHOOK_SECRET",
      "MEALDECK_STRIPE_ACCOUNT_ID",
      "MEALDECK_STRIPE_MODE",
    ]) {
      const f = fixture();
      const runtime = { ...env, [setting]: undefined };
      const { report, check } = await inspect(f, runtime);
      expect(check("stripe").settings).toEqual([setting]);
      expect(check("stripe").detail).toBe(`${setting}: missing.`);
      expect(readMealDeckStripeSettingIssues(runtime)).toEqual([{ setting, status: "missing" }]);
      expect(readMealDeckStripeConfig(runtime)).toBeNull();
      expect(report.mode).toBe("unconfigured");
      expect(f.calls.some((call) => call.host === "api.stripe.com")).toBe(false);
    }
  });
  test("invalid Stripe settings report fixed names and statuses without echoing values", async () => {
    for (const [setting, value] of [
      ["MEALDECK_STRIPE_SECRET_KEY", "pk_live_fixture_value_must_not_be_echoed"],
      ["MEALDECK_STRIPE_SECRET_KEY", "rk_live_invalid_fixture_value_must_not_be_echoed"],
      ["MEALDECK_STRIPE_WEBHOOK_SECRET", "wrong_webhook_value_must_not_be_echoed"],
      ["MEALDECK_STRIPE_ACCOUNT_ID", "wrong_account_value_must_not_be_echoed"],
      ["MEALDECK_STRIPE_MODE", "wrong_mode_value_must_not_be_echoed"],
    ]) {
      const f = fixture();
      const runtime = { ...env, [setting!]: value };
      const { report, check } = await inspect(f, runtime);
      expect(check("stripe").settings).toEqual([setting]);
      expect(check("stripe").detail).toBe(`${setting}: invalid.`);
      expect(readMealDeckStripeConfig(runtime)).toBeNull();
      const rendered = JSON.stringify(report);
      for (const forbidden of [
        value!,
        env.MEALDECK_STRIPE_SECRET_KEY,
        env.MEALDECK_STRIPE_WEBHOOK_SECRET,
        env.MEALDECK_STRIPE_ACCOUNT_ID,
        env.MEALDECK_CHECKOUT_SERVER_KEY,
        token,
      ])
        expect(rendered).not.toContain(forbidden);
      expect(f.calls.some((call) => call.host === "api.stripe.com")).toBe(false);
    }
  });
  test("key/mode mismatch identifies the pair and preserves exact mode validation", async () => {
    const mismatch = { ...env, MEALDECK_STRIPE_MODE: "live" };
    const { check } = await inspect(fixture(), mismatch);
    expect(check("stripe").settings).toEqual([
      "MEALDECK_STRIPE_SECRET_KEY",
      "MEALDECK_STRIPE_MODE",
    ]);
    expect(check("stripe").detail).toBe(
      "MEALDECK_STRIPE_SECRET_KEY: invalid (key/mode mismatch). MEALDECK_STRIPE_MODE: invalid (key/mode mismatch).",
    );
    expect(readMealDeckStripeConfig(mismatch)).toBeNull();
    for (const mode of [" test ", "TEST"]) {
      const runtime = { ...env, MEALDECK_STRIPE_MODE: mode };
      expect(readMealDeckStripeSettingIssues(runtime)).toEqual([
        { setting: "MEALDECK_STRIPE_MODE", status: "invalid" },
      ]);
      expect(readMealDeckStripeConfig(runtime)).toBeNull();
    }
    const trimmed = {
      ...env,
      MEALDECK_STRIPE_SECRET_KEY: ` ${env.MEALDECK_STRIPE_SECRET_KEY} `,
      MEALDECK_STRIPE_WEBHOOK_SECRET: ` ${env.MEALDECK_STRIPE_WEBHOOK_SECRET} `,
      MEALDECK_STRIPE_ACCOUNT_ID: ` ${env.MEALDECK_STRIPE_ACCOUNT_ID} `,
    };
    expect(readMealDeckStripeSettingIssues(trimmed)).toEqual([]);
    expect(readMealDeckStripeConfig(trimmed)).toMatchObject({
      secretKey: env.MEALDECK_STRIPE_SECRET_KEY,
      webhookSecret: env.MEALDECK_STRIPE_WEBHOOK_SECRET,
      accountId: env.MEALDECK_STRIPE_ACCOUNT_ID,
      livemode: false,
    });
  });
  test("pending public approval is separate from valid live payment setup", async () => {
    const f = fixture();
    f.state.locationMode = true;
    const { check, report } = await inspect(f, {
      ...env,
      MEALDECK_STRIPE_SECRET_KEY: "sk_live_" + "d".repeat(32),
      MEALDECK_STRIPE_MODE: "live",
      MEALDECK_CHECKOUT_INTEGRATION_APPROVED: "pending",
    });
    expect(check("stripe").state).toBe("checked");
    expect(check("stripe").settings).toEqual([]);
    expect(check("checkout").state).toBe("unverified");
    expect(check("checkout").settings).toEqual([]);
    expect(check("checkout").detail).toContain("Public checkout approval is pending");
    expect(check("checkout").detail).toContain("Keep it pending");
    expect(check("checkout").detail).not.toContain("MEALDECK_CHECKOUT_SERVER_KEY");
    expect(report.mode).toBe("live");
    expect(report.acceptingOnlineOrders).toBe(false);
  });
  test("real checkout faults remain specific while public approval stays pending", async () => {
    for (const [setting, value, status] of [
      ["MEALDECK_CHECKOUT_SERVER_KEY", undefined, "missing or invalid"],
      ["MEALDECK_ONLINE_CHECKOUT_ENABLED", "false", "disabled"],
      ["MEALDECK_ONLINE_CHECKOUT_ENABLED", undefined, "missing"],
      ["MEALDECK_ONLINE_CHECKOUT_ENABLED", "TRUE", "invalid"],
      ["MEALDECK_STRIPE_CHECKOUT_HOST", "unapproved.invalid", "invalid"],
    ] as const) {
      const { check } = await inspect(fixture(), {
        ...env,
        MEALDECK_CHECKOUT_INTEGRATION_APPROVED: "pending",
        [setting]: value,
      });
      expect(check("checkout").state).toBe("needs_setup");
      expect(check("checkout").settings).toEqual([setting]);
      expect(check("checkout").detail).toContain(`${setting}: ${status}.`);
      expect(check("checkout").detail).toContain("Public checkout approval is pending");
      expect(check("checkout").settings).not.toContain("MEALDECK_CHECKOUT_INTEGRATION_APPROVED");
    }
  });
  test("disabled or mismatched Stripe configuration never makes provider calls or reports readiness", async () => {
    for (const change of [
      { MEALDECK_STRIPE_WEBHOOK_SECRET: undefined },
      { MEALDECK_STRIPE_MODE: "live" },
      { MEALDECK_STRIPE_SECRET_KEY: "invalid" },
    ]) {
      const f = fixture();
      const { report, check } = await inspect(f, { ...env, ...change });
      expect(check("stripe").state).toBe("needs_setup");
      expect(report.mode).toBe("unconfigured");
      expect(report.acceptingOnlineOrders).toBe(false);
      expect(f.calls.some((call) => call.host === "api.stripe.com")).toBe(false);
    }
  });
  test("wrong merchant, disabled charges and failed reads have distinct guidance without identifying either account", async () => {
    for (const [change, detail, settings] of [
      [
        { accountId: "acct_otherPrivateMerchant" },
        "different merchant account",
        ["MEALDECK_STRIPE_SECRET_KEY", "MEALDECK_STRIPE_ACCOUNT_ID"],
      ],
      [{ charges: false }, "charges are disabled. Open that account in Stripe", []],
      [{ accountFails: true }, "request failed or timed out", []],
    ] as const) {
      const f = fixture();
      Object.assign(f.state, change);
      const { check, report } = await inspect(f);
      expect(check("stripe").state).toBe("needs_setup");
      expect(check("stripe").detail).toContain(detail);
      expect(check("stripe").settings).toEqual(settings);
      expect(report.acceptingOnlineOrders).toBe(false);
      expect(JSON.stringify(report)).not.toContain(env.MEALDECK_STRIPE_SECRET_KEY);
      expect(JSON.stringify(report)).not.toContain(env.MEALDECK_STRIPE_ACCOUNT_ID);
      expect(JSON.stringify(report)).not.toContain("acct_otherPrivateMerchant");
      if ("charges" in change)
        expect(check("stripe").detail).not.toContain("MEALDECK_STRIPE_SECRET_KEY");
    }
  });
  test("a closed kitchen remains closed when provider configuration is complete", async () => {
    const f = fixture();
    f.state.kitchenOpen = false;
    const { report, check } = await inspect(f);
    expect(check("stripe").state).toBe("checked");
    expect(report.acceptingOnlineOrders).toBe(false);
    expect(check("kitchen").state).toBe("needs_setup");
  });
  test("live kitchen closure preserves the account check and exposes disabled payouts separately", async () => {
    const f = fixture();
    f.state.kitchenOpen = false;
    f.state.locationMode = true;
    f.state.accountResponse = Response.json({
      id: env.MEALDECK_STRIPE_ACCOUNT_ID, charges_enabled: true, country: "GB",
      payouts_enabled: false, requirements: { disabled_reason: "private-account-details" },
    });
    const { report, check } = await inspect(f, {
      ...env, MEALDECK_STRIPE_MODE: "live", MEALDECK_STRIPE_SECRET_KEY: "sk_live_" + "a".repeat(32),
    });
    expect(report.acceptingOnlineOrders).toBe(false);
    expect(check("stripe").state).toBe("checked");
    expect(check("stripe").detail).toContain("payouts disabled");
    expect(check("kitchen").state).toBe("unverified");
    expect(check("kitchen").detail).toContain("closed or paused");
    expect(JSON.stringify(report)).not.toContain("private-account-details");
  });
  test("a wrong-mode or unreadable Terminal location does not erase a successful account check", async () => {
    for (const change of [
      { locationMode: true },
      { locationFails: true },
      { country: "US" },
      { locationResponse: new Response("private_terminal_body", { status: 401 }) },
      { locationResponse: new Response("private_terminal_body", { status: 403 }) },
      { locationResponse: new Response("private_terminal_body", { status: 503 }) },
      { locationResponse: new Response("invalid_private_terminal_json", { status: 200 }) },
    ]) {
      const f = fixture();
      Object.assign(f.state, change);
      const { check } = await inspect(f);
      expect(check("stripe").state).toBe("checked");
      expect(check("stripe").settings).toEqual([]);
      expect(check("stripe").detail).toContain("configured merchant account with charges enabled");
      expect(check("terminal").state).toBe("needs_setup");
    }
  });
  test("live-mode simulated readers are never reported configured", async () => {
    const f = fixture();
    f.state.locationMode = true;
    const { check, report } = await inspect(f, {
      ...env,
      MEALDECK_STRIPE_MODE: "live",
      MEALDECK_STRIPE_SECRET_KEY: "sk_live_" + "d".repeat(32),
      MEALDECK_TERMINAL_SIMULATED: "true",
    });
    expect(report.mode).toBe("live");
    expect(check("terminal").state).toBe("needs_setup");
  });
  test("configured Resend hook is described without claiming delivery or contacting Resend", async () => {
    const f = fixture();
    const { check } = await inspect(f, {
      ...env,
      MEALDECK_AUTH_EMAIL_ENABLED: "true",
      RESEND_API_KEY: "re_" + "e".repeat(32),
      MEALDECK_AUTH_EMAIL_FROM: "accounts@mealdeck.co.uk",
      MEALDECK_AUTH_EMAIL_HOOK_SECRET: "whsec_" + Buffer.alloc(32, 4).toString("base64"),
    });
    expect(check("email").state).toBe("configured");
    expect(check("email").detail).toContain("No email was sent");
    expect(f.calls.some((call) => call.host.includes("resend"))).toBe(false);
  });
  test("marketplace checks use only the current staff token and preserve older report compatibility", async () => {
    const f = fixture();
    const { report } = await inspect(f, {
      ...env,
      MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "true",
      MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL: "signed-off",
      MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([
        {
          connectorId: uid(20),
          platform: "deliveroo",
          externalStoreId: "private-restaurant",
          credentialPrefix: "MEALDECK_MARKETPLACE_FIXTURE",
          enabled: true,
          approval: "signed-off",
          environment: "production",
        },
      ]),
      MEALDECK_MARKETPLACE_FIXTURE_WEBHOOK_SECRET: "private-webhook-secret-" + "x".repeat(32),
    });
    expect(report.marketplaces?.[0]?.intake).toEqual({ state: "configured", configuredStores: 1 });
    expect(report.marketplaces?.every((row) => row.evidence.state === "not_configured")).toBe(true);
    expect(
      f.calls.filter((call) => call.path.endsWith("mealdeck_ops_marketplace_board")),
    ).toHaveLength(1);
    expect(
      f.calls.every((call) =>
        ["integrationfixture.supabase.co", "api.stripe.com"].includes(call.host),
      ),
    ).toBe(true);
    expect(JSON.stringify(report)).not.toContain("private-");
    expect(JSON.stringify(report)).not.toContain("This customer note");
    const { marketplaces: _marketplaces, ...legacy } = report;
    expect(integrationStatusSchema.safeParse(legacy).success).toBe(true);
  });
  test("marketplace permission and installation failures do not break other owner diagnostics", async () => {
    for (const [code, expected] of [
      ["42501", "not_permitted"],
      ["PGRST202", "setup_required"],
    ]) {
      const f = fixture();
      f.state.marketplaceError = { code: code!, message: "private-order-permission-details" };
      const { report, check } = await inspect(f);
      expect(check("stripe").state).toBe("checked");
      expect(report.marketplaces?.every((row) => row.evidence.state === expected)).toBe(true);
      expect(JSON.stringify(report)).not.toContain("private-");
    }
  });
  test("missing independent backend and conflicting project configuration cannot expose settings", async () => {
    for (const settings of [
      {},
      {
        ...env,
        DISHBEE_SUPABASE_URL: "https://other.supabase.co",
        DISHBEE_SUPABASE_ANON_KEY: "sb_publishable_other_project_key",
      },
    ]) {
      const f = fixture();
      const response = await handleIntegrationStatusRequest(request(), settings, f.fetcher);
      expect(response.status).toBe(503);
      expect(f.calls.length).toBe(0);
    }
  });
});

test("courier approval checks are read-only and cannot claim live commissioning", async () => {
  const f = fixture();
  const off = await inspect(f);
  expect(off.report.courierConfiguration).toEqual({ uberDirectBookingApproval: false, justEatGoBookingApproval: false, uberAutomaticDispatchApproval: false, uberQuotedCheckoutSettingsPresent: false });
  const signed = await inspect(fixture(), { ...env,
    MEALDECK_COURIER_BOOKING_ENABLED: "true", MEALDECK_COURIER_BOOKING_APPROVAL: "signed-off",
    MEALDECK_UBER_DIRECT_BOOKING_APPROVAL: "signed-off", MEALDECK_JUST_EAT_GO_BOOKING_APPROVAL: "signed-off",
    MEALDECK_UBER_DIRECT_AUTO_DISPATCH_ENABLED: "true", MEALDECK_UBER_DIRECT_AUTO_DISPATCH_APPROVAL: "signed-off",
    MEALDECK_UBER_DIRECT_AUTO_DISPATCH_MAX_PENCE: "500", MEALDECK_UBER_DIRECT_ALL_IN_PRICE_APPROVAL: "signed-off",
    MEALDECK_UBER_DIRECT_CHECKOUT_ENABLED: "true", MEALDECK_UBER_DIRECT_CHECKOUT_APPROVAL: "signed-off", MEALDECK_UBER_DIRECT_APPROVAL: "signed-off",
    MEALDECK_UBER_DIRECT_CHECKOUT_MAX_COST_PENCE: "500", MEALDECK_UBER_DIRECT_CHECKOUT_MAX_MERCHANT_PENCE: "300",
    MEALDECK_UBER_DIRECT_CHECKOUT_POLICY_VERSION: "fixture-v1", MEALDECK_UBER_DIRECT_CHECKOUT_FUNDING: "subsidised", MEALDECK_UBER_DIRECT_CHECKOUT_SUBSIDY_PENCE: "200",
  });
  expect(signed.report.courierConfiguration).toEqual({ uberDirectBookingApproval: true, justEatGoBookingApproval: true, uberAutomaticDispatchApproval: true, uberQuotedCheckoutSettingsPresent: true });
  expect(JSON.stringify(signed.report.courierConfiguration)).not.toContain("fixture-v1");
  expect(f.calls.every(call => ["integrationfixture.supabase.co", "api.stripe.com"].includes(call.host))).toBe(true);
});
