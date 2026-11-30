import { describe, expect, it } from "bun:test";
import {
  clearMenuPublicationRecovery,
  findMenuPublicationReceipt,
  readMenuPublicationReceipt,
  menuPublicationRecoveryKey,
  readMenuPublicationRecovery,
  saveMenuPublicationRecovery,
  type MenuPublicationRecoveryMarker,
} from "../src/lib/mealdeck-menu-publication-recovery";
import type { MenuPublicationHistory } from "../src/lib/mealdeck-menu-publication";
const marker: MenuPublicationRecoveryMarker = {
  version: 1,
  tenantId: "11111111-1111-4111-8111-111111111111",
  locationId: "22222222-2222-4222-8222-222222222222",
  actorId: "33333333-3333-4333-8333-333333333333",
  itemId: "44444444-4444-4444-8444-444444444444",
  action: "withdraw",
  expectedBasis: "a".repeat(32),
  expectedRevision: 1,
  createdAt: "2026-11-30T10:00:00.000Z",
};
const page = (): MenuPublicationHistory => ({
  version: 1,
  tenantId: marker.tenantId,
  locationId: marker.locationId,
  itemId: marker.itemId,
  entries: [
    {
      revision: 2,
      action: "withdraw",
      sku: "md-simple-77777777-7777-4777-8777-777777777777",
      recordedAt: marker.createdAt,
      actorId: marker.actorId,
      expectedBasis: marker.expectedBasis,
      preview: null,
    },
  ],
  historyCount: 2,
  historyLimit: 1,
  historyTruncated: true,
  nextBeforeRevision: 2,
});
function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}
describe("retained publication attempts", () => {
  it("persists the original expected version and action without public or private source documents", () => {
    const storage = memory();
    saveMenuPublicationRecovery(storage, marker);
    expect(readMenuPublicationRecovery(storage, marker)).toEqual(marker);
    expect(JSON.parse(storage.getItem(menuPublicationRecoveryKey(marker))!)).toEqual(marker);
    expect(() => saveMenuPublicationRecovery(storage, { ...marker, action: "publish" })).toThrow(
      "retained publication",
    );
    expect(() =>
      clearMenuPublicationRecovery(storage, { ...marker, expectedBasis: "b".repeat(32) }),
    ).toThrow("different publication");
    clearMenuPublicationRecovery(storage, marker);
    expect(readMenuPublicationRecovery(storage, marker)).toBeNull();
  });
  it("only confirms immutable history with the exact actor, action, original basis and next revision", () => {
    expect(findMenuPublicationReceipt(marker, page())).toMatchObject({
      action: "withdraw",
      revision: 2,
      expectedBasis: marker.expectedBasis,
    });
    for (const change of [
      { actorId: "55555555-5555-4555-8555-555555555555" },
      { expectedBasis: "b".repeat(32) },
      { revision: 3 },
      { action: "publish" as const },
    ]) {
      const wrong = page();
      wrong.entries[0] = { ...wrong.entries[0]!, ...change };
      expect(findMenuPublicationReceipt(marker, wrong)).toBeNull();
    }
    expect(() =>
      findMenuPublicationReceipt(marker, {
        ...page(),
        itemId: "66666666-6666-4666-8666-666666666666",
      }),
    ).toThrow("another product");
  });
  it("refuses storage loss, wrong scope and excess source fields", () => {
    const storage = memory();
    expect(() => saveMenuPublicationRecovery({ ...storage, setItem: () => {} }, marker)).toThrow(
      "No change was sent",
    );
    for (const value of [
      { ...marker, actorId: "55555555-5555-4555-8555-555555555555" },
      { ...marker, preview: { name: "Do not persist this" } },
      { ...marker, expectedRevision: -1 },
    ]) {
      storage.setItem(menuPublicationRecoveryKey(marker), JSON.stringify(value));
      expect(() => readMenuPublicationRecovery(storage, marker)).toThrow();
    }
  });
  it("starts at the first history page and follows only returned continuation cursors", async () => {
    const cursors: (number | null)[] = [];
    const receipt = await readMenuPublicationReceipt(marker, async (before) => {
      cursors.push(before);
      if (before === null)
        return {
          ...page(),
          entries: [{ ...page().entries[0]!, revision: 8 }],
          historyCount: 8,
          nextBeforeRevision: 8,
        };
      if (before === 8) return { ...page(), historyTruncated: false, nextBeforeRevision: null };
      throw new Error("A nonexistent cursor was invented.");
    });
    expect(receipt?.revision).toBe(2);
    expect(cursors).toEqual([null, 8]);
    const firstAttempt = { ...marker, expectedRevision: 0 };
    const firstReceipt = await readMenuPublicationReceipt(firstAttempt, async (before) => {
      expect(before).toBeNull();
      return {
        ...page(),
        entries: [{ ...page().entries[0]!, revision: 1 }],
        historyCount: 1,
        historyTruncated: false,
        nextBeforeRevision: null,
      };
    });
    expect(firstReceipt?.revision).toBe(1);
  });
});
