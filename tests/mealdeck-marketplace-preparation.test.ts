import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as actions from "../src/lib/mealdeck-ops-action";
import {
  marketplacePreparationInputSchema,
  marketplacePreparationResultSchema,
  marketplacePreparationSchema,
  requestMarketplacePreparation,
  type MarketplacePreparation,
  type MarketplacePreparationInput,
} from "../src/lib/mealdeck-marketplace-preparation";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = "2026-11-29T12:00:00.000Z";
const prepared: MarketplacePreparation = {
  revision: 2,
  item_states: [
    { external_line_id: "frozen-main", ready_at: "2026-11-29T11:59:58Z" },
    { external_line_id: "frozen-drink", ready_at: "2026-11-29T11:59:59Z" },
  ],
  packed_at: now,
  can_update: true,
  can_send_ready: true,
  ready_signal: null,
};
const input: MarketplacePreparationInput = {
  tenantId: id(1),
  locationId: id(2),
  orderId: id(3),
  expectedRevision: 4,
  expectedPreparationRevision: 2,
  action: "send_ready",
};
const result = {
  version: 1,
  tenantId: id(1),
  locationId: id(2),
  orderId: id(3),
  checkedAt: now,
  revision: 4,
  platformState: "accepted",
  preparation: prepared,
};
afterEach(() => mock.restore());

describe("Marketplace preparation authority and retained progress", () => {
  test("each mutation has a strict shape with independent source and preparation revisions", () => {
    expect(marketplacePreparationInputSchema.parse(input).action).toBe("send_ready");
    expect(
      marketplacePreparationInputSchema.parse({
        ...input,
        action: "set_item_ready",
        expectedPreparationRevision: 0,
        externalLineId: "frozen-main",
        ready: true,
      }).action,
    ).toBe("set_item_ready");
    expect(
      marketplacePreparationInputSchema.parse({ ...input, action: "set_packed", packed: false })
        .action,
    ).toBe("set_packed");
    for (const patch of [
      { expectedRevision: 0 },
      { expectedRevision: 4.5 },
      { expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
      { expectedPreparationRevision: -1 },
      { expectedPreparationRevision: "2" },
      { platform: "deliveroo" },
      { actor: id(4) },
      { dispatchToken: id(5) },
      { packed: true },
      { ready: true },
      { action: "set_item_ready", externalLineId: "frozen-main" },
      { action: "set_item_ready", externalLineId: "frozen-main", ready: "true" },
      { action: "set_packed", packed: true, externalLineId: "frozen-main" },
      { action: "handover" },
    ])
      expect(marketplacePreparationInputSchema.safeParse({ ...input, ...patch }).success).toBe(
        false,
      );
  });

  test("packing cannot conceal an unchecked, repeated, missing or later-prepared line", () => {
    expect(marketplacePreparationSchema.safeParse(prepared).success).toBe(true);
    for (const item_states of [
      [],
      [prepared.item_states[0], prepared.item_states[0]],
      [{ ...prepared.item_states[0], ready_at: null }, prepared.item_states[1]],
      [{ ...prepared.item_states[0], ready_at: "2026-11-29T12:00:01Z" }],
    ])
      expect(marketplacePreparationSchema.safeParse({ ...prepared, item_states }).success).toBe(
        false,
      );
    expect(marketplacePreparationSchema.safeParse({ ...prepared, revision: 0 }).success).toBe(
      false,
    );
    expect(marketplacePreparationSchema.safeParse({ ...prepared, packed_at: null }).success).toBe(
      false,
    );
    expect(
      marketplacePreparationSchema.safeParse({
        ...prepared,
        revision: 0,
        item_states: prepared.item_states.map((item) => ({ ...item, ready_at: null })),
        packed_at: null,
        can_send_ready: false,
      }).success,
    ).toBe(true);
  });

  test("a saved signal freezes edits and never treats pending or uncertain as acknowledged", () => {
    const signal = {
      command_id: id(7),
      status: "sending",
      requested_at: now,
      acknowledged_at: null,
      problem: "awaiting_acknowledgement",
    };
    const sending = {
      ...prepared,
      revision: 3,
      can_update: false,
      can_send_ready: false,
      ready_signal: signal,
    };
    expect(marketplacePreparationSchema.safeParse(sending).success).toBe(true);
    for (const patch of [
      { can_update: true },
      { can_send_ready: true },
      { packed_at: null },
      { ready_signal: { ...signal, requested_at: "2026-11-29T11:59:59Z" } },
      { ready_signal: { ...signal, status: "acknowledged" } },
      { ready_signal: { ...signal, acknowledged_at: now } },
      { ready_signal: { ...signal, status: "needs_checking", problem: null } },
      { ready_signal: { ...signal, problem: "dispatch_uncertain" } },
    ])
      expect(marketplacePreparationSchema.safeParse({ ...sending, ...patch }).success).toBe(false);
    for (const problem of ["dispatch_uncertain", "provider_rejected"])
      expect(
        marketplacePreparationSchema.safeParse({
          ...sending,
          ready_signal: { ...signal, status: "needs_checking", problem },
        }).success,
      ).toBe(true);
    const acknowledged = {
      ...signal,
      status: "acknowledged",
      acknowledged_at: now,
      problem: null,
    };
    expect(
      marketplacePreparationSchema.safeParse({ ...sending, ready_signal: acknowledged }).success,
    ).toBe(true);
    expect(
      marketplacePreparationSchema.safeParse({
        ...sending,
        ready_signal: { ...acknowledged, acknowledged_at: "2026-11-29T11:59:59Z" },
      }).success,
    ).toBe(false);
    // Saved preparation can remain visible after cancellation or withdrawal.
    expect(
      marketplacePreparationResultSchema.safeParse({
        ...result,
        platformState: "cancelled",
        preparation: { ...sending, ready_signal: acknowledged },
      }).success,
    ).toBe(true);
  });

  test("private dispatch and credential fields cannot leak into public results", () => {
    for (const patch of [
      { dispatchToken: id(6) },
      { externalOrderId: "gb:private" },
      { token: "x" },
    ])
      expect(marketplacePreparationResultSchema.safeParse({ ...result, ...patch }).success).toBe(
        false,
      );
    expect(
      marketplacePreparationResultSchema.safeParse({
        ...result,
        preparation: { ...prepared, dispatch_token: id(6) },
      }).success,
    ).toBe(false);
  });

  test("browser accepts only fresh results for the same order and both revision floors", async () => {
    spyOn(Date, "now").mockReturnValue(Date.parse(now));
    const request = spyOn(actions, "requestOpsAction").mockResolvedValue(result);
    const controller = new AbortController();
    expect(await requestMarketplacePreparation(input, controller.signal)).toEqual(result);
    expect(request).toHaveBeenCalledWith(
      "/api/ops/marketplace/preparation",
      input,
      marketplacePreparationResultSchema,
      controller.signal,
    );
    for (const patch of [
      { tenantId: id(8) },
      { locationId: id(8) },
      { orderId: id(8) },
      { revision: 3 },
      { preparation: { ...prepared, revision: 1 } },
      { checkedAt: "2026-11-29T11:59:00Z" },
      { checkedAt: "2026-11-29T12:00:06Z" },
    ]) {
      request.mockResolvedValue({ ...result, ...patch });
      await expect(requestMarketplacePreparation(input, controller.signal)).rejects.toThrow(
        "could not be verified",
      );
    }
  });
});
