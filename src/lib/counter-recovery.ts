import { z } from "zod";

const record = z.strictObject({
  quoteId: z.uuid(),
  attemptId: z.uuid(),
  mode: z.enum(["member", "guest"]),
  scheduledFor: z.string().min(1).max(40).optional(),
});
export type CounterAttempt = z.infer<typeof record>;
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const key = (claim: string) => "md-counter-payment:" + z.uuid().parse(claim);

export function readCounterAttempt(storage: Store, claim: string) {
  const raw = storage.getItem(key(claim));
  return raw === null ? null : record.parse(JSON.parse(raw));
}

export function saveCounterAttempt(storage: Store, claim: string, attempt: CounterAttempt) {
  const value = JSON.stringify(record.parse(attempt));
  const existing = readCounterAttempt(storage, claim);
  if (existing && JSON.stringify(existing) !== value)
    throw new Error("Check the original counter payment first.");
  storage.setItem(key(claim), value);
  if (storage.getItem(key(claim)) !== value)
    throw new Error("Enable tab storage to resume this payment safely.");
}

export function forgetCounterAttempt(storage: Store, claim: string, attempt: CounterAttempt) {
  if (
    JSON.stringify(readCounterAttempt(storage, claim)) !== JSON.stringify(record.parse(attempt))
  ) {
    throw new Error("The saved payment changed. Check it again.");
  }
  storage.removeItem(key(claim));
}
