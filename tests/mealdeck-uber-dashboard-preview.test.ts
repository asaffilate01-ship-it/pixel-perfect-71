import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { dashboardPreviewState } from "../src/lib/mealdeck-uber-dashboard-preview";
import { handleUberDashboardPreview } from "../src/lib/mealdeck-uber-dashboard-preview.server";

const uid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const scope = { tenantId: uid(1), locationId: uid(2), orderId: uid(3) };
const claimId = uid(4);
const env = {
  MEALDECK_UBER_DASHBOARD_PREVIEW_ENABLED: "true",
  MEALDECK_UBER_DASHBOARD_PREVIEW_APPROVAL: "internal-review-only",
  MEALDECK_SUPABASE_URL: "https://dashboardfixture.supabase.co",
  MEALDECK_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_dashboard_fixture_public",
  MEALDECK_TENANT_ID: scope.tenantId,
  MEALDECK_LUTON_LOCATION_ID: scope.locationId,
};
const token = "Bearer synthetic_verified_staff_session";
const request = (action: object, overrides: RequestInit = {}) =>
  new Request("https://mealdeck.co.uk/api/ops/internal-dashboard-preview", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://mealdeck.co.uk",
      Authorization: token,
    },
    body: JSON.stringify({ ...scope, ...action }),
    ...overrides,
  });
const receipt = (extra: Record<string, unknown> = {}) => ({
  orderId: scope.orderId,
  claimId,
  storeOrderId: "0042",
  claimedByCurrentActor: true,
  state: "claimed",
  version: 1,
  created: false,
  maxFeePence: 500,
  staffDeliveryId: null,
  staffFeePence: null,
  feeReviewRequired: false,
  updatedAt: "2026-12-09T10:00:00+00:00",
  ...extra,
});
function fixture(...responses: Array<Response | Error>) {
  const calls: Array<{ name: string; body: Record<string, unknown> }> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const target = new URL(url);
    expect(target.hostname).toBe("dashboardfixture.supabase.co");
    expect(target.pathname).toMatch(
      /^\/rest\/v1\/rpc\/mealdeck_ops_uber_dashboard_(claim|read|record)$/,
    );
    const auth = new Headers(init.headers);
    expect(auth.get("Authorization")).toBe(token);
    expect(auth.get("apikey")).toBe(env.MEALDECK_SUPABASE_PUBLISHABLE_KEY);
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    calls.push({ name: target.pathname.split("_").at(-1)!, body: JSON.parse(String(init.body)) });
    const result = responses.shift();
    if (!result || result instanceof Error) throw result ?? new Error("unexpected request");
    return result;
  }) as typeof fetch;
  return { calls, fetcher };
}
const response = (body: unknown, status = 200) => Response.json(body, { status });

describe("unmounted MealDeck Uber Dashboard preview", () => {
  test("default flags and missing approval make no call; no route or KDS link mounts it", async () => {
    const h = fixture();
    for (const settings of [
      {},
      { ...env, MEALDECK_UBER_DASHBOARD_PREVIEW_APPROVAL: "" },
      { ...env, MEALDECK_UBER_DASHBOARD_PREVIEW_ENABLED: "false" },
    ]) {
      expect(
        (await handleUberDashboardPreview(request({ action: "read" }), settings, h.fetcher)).status,
      ).toBe(404);
    }
    expect(h.calls).toHaveLength(0);
    const files = readdirSync(new URL("../src/routes/", import.meta.url), {
      recursive: true,
      encoding: "utf8",
    });
    const entryPoints = files
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => "routes/" + file);
    entryPoints.push("components/ops/kds-panel.tsx", "routeTree.gen.ts");
    for (const file of entryPoints) {
      const text = readFileSync(new URL("../src/" + file, import.meta.url), "utf8");
      expect(text).not.toMatch(
        /handleUberDashboardPreview|mealdeck-uber-dashboard-preview|internal-dashboard-preview/,
      );
    }
  });
  test("wrong origin, scope, absent bearer, or extra authority reject before the database", async () => {
    const h = fixture();
    for (const req of [
      request({ action: "claim", claimId, driverId: uid(7) }),
      request({ action: "claim", claimId, provider: "uber_direct" }),
      request({ action: "claim", claimId, locationId: uid(7) }),
      request(
        { action: "read" },
        {
          headers: {
            "Content-Type": "application/json",
            Origin: "https://foreign.example",
            Authorization: token,
          },
        },
      ),
      request(
        { action: "read" },
        { headers: { "Content-Type": "application/json", Origin: "https://mealdeck.co.uk" } },
      ),
    ])
      expect((await handleUberDashboardPreview(req, env, h.fetcher)).status).toBeLessThan(500);
    expect(h.calls).toHaveLength(0);
  });
  test("only a newly created claim with exact scoped readback grants created; recovery preserves the original", async () => {
    const h = fixture(
      response(receipt({ created: true })),
      response(receipt()),
      response(receipt()),
      response(receipt()),
      response(receipt()),
    );
    const first = await handleUberDashboardPreview(
      request({ action: "claim", claimId }),
      env,
      h.fetcher,
    );
    const initial = await first.json();
    expect(initial.receipt.created).toBe(true);
    expect(initial.receipt.storeOrderId).toBe("0042");
    expect(first.headers.get("Cache-Control")).toBe("no-store, private");
    const replay = await handleUberDashboardPreview(
      request({ action: "claim", claimId: uid(8) }),
      env,
      h.fetcher,
    );
    expect((await replay.json()).receipt).toEqual(receipt());
    const read = await handleUberDashboardPreview(request({ action: "read" }), env, h.fetcher);
    expect(dashboardPreviewState((await read.json()).receipt)).toBe("claim_reserved");
    expect(h.calls.map((x) => x.name)).toEqual(["claim", "read", "claim", "read", "read"]);
    expect(h.calls[0]?.body).toEqual({
      p_tenant: scope.tenantId,
      p_location: scope.locationId,
      p_order: scope.orderId,
      p_claim: claimId,
    });
  });
  test("uncertain and staff-entered receipts use the same immutable claim, never provider/KDS status", async () => {
    const uncertain = receipt({ state: "uncertain", version: 2 });
    const entered = receipt({
      state: "staff_recorded",
      version: 3,
      staffDeliveryId: "del_test",
      staffFeePence: 600,
      feeReviewRequired: true,
    });
    const h = fixture(
      response(uncertain),
      response(uncertain),
      response(entered),
      response(entered),
      response(entered),
      response(entered),
    );
    const recordUnknown = {
      action: "record",
      claimId,
      expectedVersion: 1,
      outcome: { kind: "uncertain" },
    };
    const recorded = {
      action: "record",
      claimId,
      expectedVersion: 2,
      outcome: { kind: "staff_recorded", receiptId: "del_test", feePence: 600 },
    };
    const one = await handleUberDashboardPreview(request(recordUnknown), env, h.fetcher);
    expect(dashboardPreviewState((await one.json()).receipt)).toBe(
      "verify_original_dashboard_order",
    );
    for (let i = 0; i < 2; i++) {
      const saved = await handleUberDashboardPreview(request(recorded), env, h.fetcher);
      const projected = (await saved.json()).receipt;
      expect(projected).toEqual(entered);
      expect(dashboardPreviewState(projected)).toBe("staff_evidence");
      expect(Object.keys(projected).join()).not.toMatch(/handover|providerStatus|paid|delivered/i);
    }
    expect(h.calls.map((x) => x.name)).toEqual([
      "record",
      "read",
      "record",
      "read",
      "record",
      "read",
    ]);
    expect(h.calls[2]?.body).toEqual(h.calls[4]?.body);
    expect(h.calls[2]?.body.p_staff_id).toBe("del_test");
    expect(h.calls[2]?.body.p_fee_pence).toBe(600);
  });
  test("lost, oversized, cross-order or conflicting mutation/readback does not retry or confirm", async () => {
    for (const responses of [
      [new Error("private backend clue")],
      [new Response("x".repeat(5000), { headers: { "Content-Type": "application/json" } })],
      [response(receipt({ orderId: uid(15), created: true }))],
      [response(receipt({ created: true })), response(null)],
      [response(receipt({ created: true })), response(receipt({ claimId: uid(11) }))],
    ]) {
      const h = fixture(...responses);
      const result = await handleUberDashboardPreview(
        request({ action: "claim", claimId }),
        env,
        h.fetcher,
      );
      expect(result.status).toBe(503);
      expect(await result.text()).not.toMatch(/0042|private backend clue|del_/);
      expect(h.calls.filter((x) => x.name === "claim")).toHaveLength(1);
    }
  });
  test("database MFA and stale errors are safe and never trigger another write", async () => {
    const h = fixture(
      response({ code: "42501", message: "private factor information" }, 403),
      response({ code: "P0001", message: "mealdeck_uber_dashboard_stale" }, 400),
    );
    const forbidden = await handleUberDashboardPreview(request({ action: "read" }), env, h.fetcher);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.text()).not.toContain("private factor information");
    const stale = await handleUberDashboardPreview(
      request({ action: "record", claimId, expectedVersion: 1, outcome: { kind: "uncertain" } }),
      env,
      h.fetcher,
    );
    expect(stale.status).toBe(409);
    expect(h.calls.map((x) => x.name)).toEqual(["read", "record"]);
  });
});
