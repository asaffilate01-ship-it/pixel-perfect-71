import { describe, expect, test } from "bun:test";
import { sendDeliverooMarketplaceReady } from "../src/lib/mealdeck-marketplace-ready-api.server";

const order = "gb:10000000-0000-4000-8000-000000000001";
const token = "offline-deliveroo-ready-token";
const now = Date.parse("2026-11-30T12:00:00.000Z");
const at = "2026-11-30T12:00:00.123456Z";

describe("Deliveroo ready signal transport", () => {
  test("sends one fixed preparation request preserving the saved UTC timestamp", async () => {
    for (const timestamp of [at, at.replace("Z", "+00:00")]) {
      let calls = 0;
      const fetcher = (async (url, init) => {
        calls++;
        expect(url).toBe(
          "https://api.developers.deliveroo.com/order/v1/orders/" +
            encodeURIComponent(order) +
            "/prep_stage",
        );
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + token);
        expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
        expect(JSON.parse(String(init?.body))).toEqual({
          stage: "ready_for_collection",
          occurred_at: timestamp,
        });
        expect(init?.redirect).toBe("error");
        expect(init?.cache).toBe("no-store");
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        return new Response(null, { status: 200 });
      }) as typeof fetch;
      expect(await sendDeliverooMarketplaceReady(order, token, timestamp, fetcher, () => now)).toBe(
        "acknowledged",
      );
      expect(calls).toBe(1);
    }
  });

  test("only HTTP 200 acknowledges; only documented errors establish rejection", async () => {
    for (const status of [
      200, 201, 202, 204, 301, 302, 304, 400, 401, 402, 403, 404, 408, 409, 422, 429, 500, 503,
    ]) {
      let calls = 0;
      const outcome = await sendDeliverooMarketplaceReady(
        order,
        token,
        at,
        (async () => {
          calls++;
          return new Response(null, { status });
        }) as typeof fetch,
        () => now,
      );
      expect(outcome).toBe(
        status === 200
          ? "acknowledged"
          : [400, 401, 404].includes(status)
            ? "rejected"
            : "uncertain",
      );
      expect(calls).toBe(1);
    }
  });

  test("refuses unbound order identities, credentials and non-UTC or malformed timestamps before fetch", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls++;
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    for (const [id, credential, timestamp] of [
      ["display-12345", token, at],
      ["fr:" + order.slice(3), token, at],
      [order + "/../../accept", token, at],
      ["https://other.invalid/order", token, at],
      [order, "short", at],
      [order, token + "\n", at],
      [order, "a".repeat(8193), at],
      [order, token, "2026-11-30T13:00:00+01:00"],
      [order, token, "2026-11-30T24:00:00Z"],
      [order, token, "2026-11-30T12:00:60Z"],
      [order, token, "2026-11-31T12:00:00Z"],
      [order, token, "2026-11-30T12:00:00." + "1".repeat(50) + "Z"],
    ])
      await expect(
        sendDeliverooMarketplaceReady(id!, credential!, timestamp!, fetcher, () => now),
      ).rejects.toThrow("provider_ready_request_unverified");
    expect(calls).toBe(0);
  });

  test("enforces the documented event window without replacing its timestamp", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls++;
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    for (const time of [now - 60 * 60_000, now + 5 * 60_000])
      expect(
        await sendDeliverooMarketplaceReady(
          order,
          token,
          new Date(time).toISOString(),
          fetcher,
          () => now,
        ),
      ).toBe("acknowledged");
    for (const time of [now - 60 * 60_000 - 1, now + 5 * 60_000 + 1])
      await expect(
        sendDeliverooMarketplaceReady(
          order,
          token,
          new Date(time).toISOString(),
          fetcher,
          () => now,
        ),
      ).rejects.toThrow();
    for (const clock of [NaN, Infinity, -1])
      await expect(
        sendDeliverooMarketplaceReady(order, token, at, fetcher, () => clock),
      ).rejects.toThrow();
    expect(calls).toBe(2);
  });

  test("redirects and transport failures remain uncertain and never cause a retry", async () => {
    for (const fail of [false, true]) {
      let calls = 0;
      const fetcher = (async () => {
        calls++;
        if (fail) throw new Error("private transport detail");
        const response = new Response(null, { status: 200 });
        Object.defineProperty(response, "redirected", { value: true });
        return response;
      }) as typeof fetch;
      expect(await sendDeliverooMarketplaceReady(order, token, at, fetcher, () => now)).toBe(
        "uncertain",
      );
      expect(calls).toBe(1);
    }
  });
});
