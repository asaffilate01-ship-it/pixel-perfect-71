import { describe, expect, it } from "bun:test";
import {
  clearMenuCreateRecovery,
  menuCreateRecoveryKey,
  readMenuCreateRecovery,
  readMenuCreateSavedBookmark,
  menuCreateSavedBookmarkKey,
  saveMenuCreateRecovery,
  saveMenuCreateSavedBookmark,
  type MenuCreateRecoveryMarker,
} from "../src/lib/mealdeck-menu-create-recovery";

const marker: MenuCreateRecoveryMarker = {
  version: 1,
  tenantId: "11111111-1111-4111-8111-111111111111",
  locationId: "22222222-2222-4222-8222-222222222222",
  actorId: "33333333-3333-4333-8333-333333333333",
  requestId: "44444444-4444-4444-8444-444444444444",
  createdAt: "2026-11-30T10:00:00.000Z",
};
function memory() {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
  };
}

describe("new product creation recovery", () => {
  it("persists only original scoped request identity and recovers it after a reload", () => {
    const storage = memory();
    saveMenuCreateRecovery(storage, marker);
    expect(readMenuCreateRecovery(storage, marker)).toEqual(marker);
    expect(Object.keys(JSON.parse(storage.getItem(menuCreateRecoveryKey(marker))!))).toEqual([
      "version",
      "tenantId",
      "locationId",
      "actorId",
      "requestId",
      "createdAt",
    ]);
    expect(
      readMenuCreateRecovery(storage, {
        ...marker,
        actorId: "55555555-5555-4555-8555-555555555555",
      }),
    ).toBeNull();
    expect(
      readMenuCreateRecovery(storage, {
        ...marker,
        locationId: "66666666-6666-4666-8666-666666666666",
      }),
    ).toBeNull();
  });

  it("never replaces or clears another unresolved creation", () => {
    const storage = memory();
    saveMenuCreateRecovery(storage, marker);
    const other = { ...marker, requestId: "77777777-7777-4777-8777-777777777777" };
    expect(() => saveMenuCreateRecovery(storage, other)).toThrow("saved product request");
    expect(() => clearMenuCreateRecovery(storage, other)).toThrow("different product request");
    expect(readMenuCreateRecovery(storage, marker)).toEqual(marker);
    clearMenuCreateRecovery(storage, marker);
    expect(readMenuCreateRecovery(storage, marker)).toBeNull();
  });

  it("refuses corrupted or cross-scope markers without silently erasing them", () => {
    const storage = memory();
    const key = menuCreateRecoveryKey(marker);
    for (const corrupt of [
      "not-json",
      JSON.stringify({ ...marker, actorId: "55555555-5555-4555-8555-555555555555" }),
      JSON.stringify({ ...marker, productName: "private draft" }),
    ]) {
      storage.setItem(key, corrupt);
      expect(() => readMenuCreateRecovery(storage, marker)).toThrow();
      expect(() => saveMenuCreateRecovery(storage, marker)).toThrow();
      expect(storage.getItem(key)).toBe(corrupt);
    }
  });

  it("requires storage readback before a caller can send and verifies removal", () => {
    const storage = memory();
    const droppedWrite = { ...storage, setItem: () => {} };
    expect(() => saveMenuCreateRecovery(droppedWrite, marker)).toThrow("No new product was sent");
    const deniedWrite = {
      ...storage,
      setItem: () => {
        throw new Error("Storage unavailable");
      },
    };
    expect(() => saveMenuCreateRecovery(deniedWrite, marker)).toThrow("Storage unavailable");
    saveMenuCreateRecovery(storage, marker);
    expect(() => clearMenuCreateRecovery({ ...storage, removeItem: () => {} }, marker)).toThrow(
      "remains on this device",
    );
    expect(readMenuCreateRecovery(storage, marker)).toEqual(marker);
  });

  it("retains a minimal confirmed reference after unresolved recovery is cleared", () => {
    const storage = memory();
    const bookmark = {
      ...marker,
      itemId: "88888888-8888-4888-8888-888888888888",
      recordedAt: "2026-11-30T10:01:00.000Z",
    };
    saveMenuCreateRecovery(storage, marker);
    saveMenuCreateSavedBookmark(storage, bookmark);
    clearMenuCreateRecovery(storage, marker);
    expect(readMenuCreateRecovery(storage, marker)).toBeNull();
    expect(readMenuCreateSavedBookmark(storage, marker)).toEqual(bookmark);
    expect(Object.keys(JSON.parse(storage.getItem(menuCreateSavedBookmarkKey(marker))!))).toEqual([
      "version",
      "tenantId",
      "locationId",
      "actorId",
      "requestId",
      "createdAt",
      "itemId",
      "recordedAt",
    ]);
    expect(
      readMenuCreateSavedBookmark(storage, {
        ...marker,
        actorId: "55555555-5555-4555-8555-555555555555",
      }),
    ).toBeNull();
    expect(() =>
      saveMenuCreateSavedBookmark(
        { ...storage, setItem: () => {} },
        { ...bookmark, itemId: "99999999-9999-4999-8999-999999999999" },
      ),
    ).toThrow("could not be retained");
    storage.setItem(
      menuCreateSavedBookmarkKey(marker),
      JSON.stringify({ ...bookmark, name: "must not persist" }),
    );
    expect(() => readMenuCreateSavedBookmark(storage, marker)).toThrow();
  });
});
