import { expect, test } from "bun:test";
import {
  saveCounterAttempt,
  readCounterAttempt,
  forgetCounterAttempt,
} from "../src/lib/counter-recovery";
import { readCashAttempt, saveCashAttempt } from "../src/lib/mealdeck-cash-recovery";
import { claimBasket } from "../src/lib/counter-link";
import {
  prepareLaunchCheckout,
  readLaunchCheckoutTransfer,
  clearLaunchCheckoutTransfer,
} from "../src/lib/launch-basket-transfer";
import {
  emptyTimedLaunchBasket,
  updateTimedLaunchBasket,
} from "../src/lib/launch-basket-expiration";
import { addLaunchPick } from "../src/lib/launch-menu-picks";
import { launchMenuBrands } from "../src/lib/launch-menu-catalogue";

function store() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
    data,
  };
}
const claim = crypto.randomUUID();
const attempt = {
  quoteId: crypto.randomUUID(),
  attemptId: crypto.randomUUID(),
  mode: "guest" as const,
  scheduledFor: "2026-12-24T20:00:00.000Z",
};

test("phone retries preserve identity, attempt and scheduled slot, late results cannot clear new records", () => {
  const storage = store();
  saveCounterAttempt(storage, claim, attempt);
  saveCounterAttempt(storage, claim, attempt);
  expect(readCounterAttempt(storage, claim)).toEqual(attempt);
  expect(readCounterAttempt(storage, crypto.randomUUID())).toBeNull();
  for (const patch of [
    { mode: "member" as const },
    { scheduledFor: "changed" },
    { attemptId: crypto.randomUUID() },
  ]) {
    expect(() => saveCounterAttempt(storage, claim, { ...attempt, ...patch })).toThrow();
    expect(() => forgetCounterAttempt(storage, claim, { ...attempt, ...patch })).toThrow();
  }
  forgetCounterAttempt(storage, claim, attempt);
  expect(readCounterAttempt(storage, claim)).toBeNull();
  expect(() => saveCounterAttempt({ ...storage, setItem: () => {} }, claim, attempt)).toThrow();
});
test("a cash reservation survives reload separately from an attested confirmation", () => {
  const storage = store();
  const saved = {
    version: 1 as const,
    createdAt: new Date().toISOString(),
    quoteId: attempt.quoteId,
    attemptId: attempt.attemptId,
  };
  saveCashAttempt(storage, "cash", { ...saved, reservationOnly: true });
  expect(readCashAttempt(storage, "cash")?.reservationOnly).toBe(true);
  saveCashAttempt(storage, "cash", saved);
  expect(readCashAttempt(storage, "cash")).toEqual(saved);
});
test("lost redemption response reuses one private tab key, timed basket preserves binding, ordinary checkout clears it", async () => {
  const storage = store(),
    originalFetch = globalThis.fetch;
  const prior = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true });
  const code = crypto.randomUUID(),
    attempts: string[] = [];
  try {
    globalThis.fetch = (async (_url, options) => {
      attempts.push(JSON.parse(String(options?.body)).claimKey);
      if (attempts.length === 1) throw new Error("lost");
      return Response.json({ basket: "synthetic", bound: true });
    }) as typeof fetch;
    await expect(claimBasket(code)).rejects.toThrow();
    const result = await claimBasket(code);
    expect(attempts).toEqual([result.claimKey, result.claimKey]);
    expect(JSON.stringify([...storage.data])).not.toContain(code);
    const brand = launchMenuBrands.find((b) => b.id === "skorch-burgers")!;
    const item = brand.sections.flatMap((s) => s.items).find((i) => i.name === "The Ace")!;
    const picks = addLaunchPick([], brand.id, item.id, {}, 1);
    expect(picks.length).toBe(1);
    const timed = updateTimedLaunchBasket(emptyTimedLaunchBasket(), picks);
    prepareLaunchCheckout(picks, timed, result.claimKey);
    expect(readLaunchCheckoutTransfer().claimKey).toBe(result.claimKey);
    prepareLaunchCheckout(picks, timed);
    expect(readLaunchCheckoutTransfer().claimKey).toBeUndefined();
  } finally {
    clearLaunchCheckoutTransfer();
    globalThis.fetch = originalFetch;
    if (prior) Object.defineProperty(globalThis, "sessionStorage", prior);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});
