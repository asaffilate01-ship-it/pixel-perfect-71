import { describe, expect, test } from "bun:test";
import { readMarketplaceReadiness } from "../src/lib/mealdeck-marketplace-readiness.server";
import { marketplaceReadinessSchema } from "../src/lib/mealdeck-integration-status";
import type { MealDeckRuntimeEnv } from "../src/lib/mealdeck-runtime-config";

const uid = (n: number) => "48000000-0000-4000-8000-" + String(n).padStart(12, "0");
const scope = { tenantId: uid(1), locationId: uid(2) };
const at = "2026-11-29T12:00:00.000Z";
const now = Date.parse(at);
const sources = ["deliveroo", "uber_eats", "just_eat"] as const;
function settings() {
  const registrations = sources.map((platform, index) => ({
    connectorId: uid(index + 10),
    platform,
    externalStoreId: "private-store-" + platform,
    credentialPrefix: "MEALDECK_MARKETPLACE_FIXTURE_" + index,
    enabled: true,
    approval: "signed-off",
    environment: "production",
    ...(platform === "uber_eats" ? { uberReleaseMode: "standard" } : {}),
  }));
  const env: MealDeckRuntimeEnv = {
    MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "true",
    MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL: "signed-off",
    MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify(registrations),
  };
  for (let index = 0; index < sources.length; index += 1)
    for (const suffix of ["WEBHOOK_SECRET", "CLIENT_SECRET", "ACCESS_TOKEN", "AUTHORIZATION_KEY"])
      env["MEALDECK_MARKETPLACE_FIXTURE_" + index + "_" + suffix] =
        "private-credential-" + "x".repeat(32);
  return { env, registrations };
}
function connection(platform: (typeof sources)[number], id = sources.indexOf(platform) + 10) {
  return {
    connector_id: uid(id),
    platform,
    observe_enabled: true,
    commissioned_at: "2026-11-01T12:00:00.000Z" as string | null,
    last_seen_at: "2026-11-28T12:00:00.000Z" as string | null,
    health_status: "healthy",
    health_error_code: null as string | null,
    label: "Private station label",
    external_store_id: "private-store-identity",
  };
}
function board(connections = sources.map((source) => connection(source))) {
  return {
    version: 1,
    tenant_id: scope.tenantId,
    location_id: scope.locationId,
    server_time: at,
    connections_limited: false,
    connections,
    orders: [{ notes: "private-customer-note", customerPhone: "private-phone" }],
  };
}
async function inspect(env: MealDeckRuntimeEnv, data: unknown = board()) {
  let calls = 0;
  const result = await readMarketplaceReadiness(
    env,
    scope,
    async () => {
      calls += 1;
      return { data, error: null };
    },
    () => now,
  );
  expect(calls).toBe(1);
  expect(result).toHaveLength(3);
  for (const item of result) expect(marketplaceReadinessSchema.safeParse(item).success).toBe(true);
  return result;
}

describe("marketplace readiness without provider access", () => {
  test("aggregates each platform and retains historical activity without claiming a live feed", async () => {
    const { env } = settings();
    const second = connection("deliveroo", 20);
    second.last_seen_at = "2026-11-29T11:00:00.000Z";
    const result = await inspect(
      env,
      board([...sources.map((source) => connection(source)), second]),
    );
    expect(result.map((row) => row.intake)).toEqual([
      { state: "configured", configuredStores: 1 },
      { state: "configured", configuredStores: 1 },
      { state: "configured", configuredStores: 1 },
    ]);
    expect(result[0]!.evidence).toEqual({
      state: "activity_recorded",
      registeredStores: 2,
      commissionedStores: 2,
      observingStores: 2,
      storesWithActivity: 2,
      lastActivityAt: second.last_seen_at,
      limited: false,
    });
    expect(result[1]!.evidence.registeredStores).toBe(1);
    expect(result[2]!.evidence.lastActivityAt).toBe("2026-11-28T12:00:00.000Z");
    const output = JSON.stringify(result);
    for (const privateValue of [
      "private-",
      "Private station",
      uid(10),
      "healthy",
      "connected",
      '"state":"live"',
    ])
      expect(output).not.toContain(privateValue);
  });

  test("disabled intake does not erase recorded kitchen evidence", async () => {
    const result = await inspect({}, board());
    expect(result.every((row) => row.intake.state === "paused")).toBe(true);
    expect(result.every((row) => row.evidence.state === "activity_recorded")).toBe(true);
    const absent = await inspect({}, board([]));
    expect(absent.every((row) => row.evidence.state === "not_configured")).toBe(true);
  });

  test("malformed, duplicate and unapproved configuration fails closed without echoing values", async () => {
    const { env, registrations } = settings();
    for (const change of [
      { MEALDECK_MARKETPLACE_CONNECTIONS: "private-malformed-json" },
      { MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([...registrations, registrations[0]]) },
      {
        MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([
          { ...registrations[0], unexpectedSecret: "private-secret" },
        ]),
      },
      { MEALDECK_MARKETPLACE_PROVIDERS_APPROVAL: "unconfigured" },
      { MEALDECK_MARKETPLACE_PROVIDERS_ENABLED: "invalid-private-setting" },
    ]) {
      const result = await inspect({ ...env, ...change });
      expect(result.every((row) => row.intake.state === "needs_setup")).toBe(true);
      expect(JSON.stringify(result)).not.toContain("private-");
    }
  });

  test("uses actual intake credential and release-mode validation per platform", async () => {
    const { env, registrations } = settings();
    const invalidSecrets = await inspect({
      ...env,
      MEALDECK_MARKETPLACE_FIXTURE_0_WEBHOOK_SECRET: "too-short",
      MEALDECK_MARKETPLACE_FIXTURE_2_AUTHORIZATION_KEY: "x".repeat(23),
    });
    expect(invalidSecrets.map((row) => row.intake.state)).toEqual([
      "needs_setup",
      "configured",
      "needs_setup",
    ]);
    const noUberMode = registrations.map(({ uberReleaseMode: _mode, ...rest }) => rest);
    expect(
      (await inspect({ ...env, MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify(noUberMode) }))[1]!
        .intake.state,
    ).toBe("needs_setup");
    const disabledCopy = {
      ...registrations[0],
      connectorId: uid(20),
      externalStoreId: "another-store",
      enabled: false,
    };
    const partial = await inspect({
      ...env,
      MEALDECK_MARKETPLACE_CONNECTIONS: JSON.stringify([...registrations, disabledCopy]),
    });
    expect(partial[0]!.intake).toEqual({ state: "partial", configuredStores: 1 });
  });

  test("permission, missing schema and unavailable reads remain explicit and private", async () => {
    for (const [code, state] of [
      ["42501", "not_permitted"],
      ["PGRST202", "setup_required"],
      ["42883", "setup_required"],
      ["XX000", "unverified"],
    ]) {
      const result = await readMarketplaceReadiness(
        settings().env,
        scope,
        async () => ({
          data: { private_customer: "secret" },
          error: { code, message: "private-provider-error" },
        }),
        () => now,
      );
      expect(result.every((row) => row.evidence.state === state)).toBe(true);
      expect(result.every((row) => row.evidence.registeredStores === null)).toBe(true);
      expect(JSON.stringify(result)).not.toContain("private-");
    }
    const result = await readMarketplaceReadiness(
      settings().env,
      scope,
      async () => {
        throw new Error("private-network-error");
      },
      () => now,
    );
    expect(result.every((row) => row.evidence.state === "unverified")).toBe(true);
  });

  test("wrong scope, stale/future boards and duplicate connectors cannot become evidence", async () => {
    for (const invalid of [
      null,
      { ...board(), tenant_id: uid(88) },
      { ...board(), location_id: uid(99) },
      { ...board(), server_time: new Date(now - 60_001).toISOString() },
      { ...board(), server_time: new Date(now + 5_001).toISOString() },
      board([connection("deliveroo"), connection("just_eat", 10)]),
    ]) {
      const result = await inspect(settings().env, invalid);
      expect(result.every((row) => row.evidence.state === "unverified")).toBe(true);
      expect(result.every((row) => row.evidence.registeredStores === null)).toBe(true);
    }
  });

  test("partial inventories never imply that an omitted platform is unregistered", async () => {
    const result = await inspect(settings().env, {
      ...board([connection("deliveroo")]),
      connections_limited: true,
    });
    expect(result.every((row) => row.evidence.state === "partial" && row.evidence.limited)).toBe(
      true,
    );
    expect(result[2]!.evidence.registeredStores).toBe(0);
  });

  test("paused, absent-activity, degraded and future evidence produce distinct safe states", async () => {
    const deliveroo = { ...connection("deliveroo"), observe_enabled: false };
    const uber = { ...connection("uber_eats"), last_seen_at: null };
    const jet = {
      ...connection("just_eat"),
      commissioned_at: "2026-12-01T00:00:00.000Z",
      last_seen_at: "2026-12-01T00:00:00.000Z",
    };
    const result = await inspect(settings().env, board([deliveroo, uber, jet]));
    expect(result.map((row) => row.evidence.state)).toEqual([
      "paused",
      "waiting",
      "needs_attention",
    ]);
    expect(result[2]!.evidence.commissionedStores).toBe(0);
    expect(result[2]!.evidence.storesWithActivity).toBe(0);
    expect(result[2]!.evidence.lastActivityAt).toBeNull();
    const degraded = {
      ...connection("deliveroo"),
      health_status: "degraded",
      health_error_code: "private-error",
    };
    const held = await inspect(settings().env, board([degraded]));
    expect(held[0]!.evidence.state).toBe("needs_attention");
    expect(JSON.stringify(held)).not.toContain("private-");
    const unconfigured = await inspect(
      settings().env,
      board([{ ...connection("deliveroo"), health_status: "unconfigured" }]),
    );
    expect(unconfigured[0]!.evidence.state).toBe("needs_attention");
  });
});
