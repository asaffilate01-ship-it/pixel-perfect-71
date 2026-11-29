/** Browser convenience only; not payment, delivery or kitchen authority. */
export const ORDER_CONTEXT_KEY = "mealdeck-order-context-v2";
export const ORDER_CONTEXT_TTL_MS = 20 * 60 * 1000;
export type OrderMethod = "delivery" | "pickup" | "curbside";
export type OrderContext = { method: OrderMethod; asap: boolean; expiresAt: number };
const validMethod = (value: unknown): value is OrderMethod =>
  value === "delivery" || value === "pickup" || value === "curbside";

export function encodeOrderContext(method: OrderMethod, asap: boolean, now = Date.now()): string {
  return JSON.stringify({ version: 2, method, asap, expiresAt: now + ORDER_CONTEXT_TTL_MS });
}

export function readOrderContext(raw: string | null, now = Date.now()): OrderContext | null {
  if (!raw || raw.length > 512 || !Number.isSafeInteger(now) || now < 0) return null;
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.version !== 2 || !validMethod(value.method) || typeof value.asap !== "boolean" ||
      !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now ||
      value.expiresAt > now + ORDER_CONTEXT_TTL_MS) return null;
    // Delivery must be checked again against the live server on remount.
    return { method: value.method, asap: value.method !== "delivery" && value.asap, expiresAt: value.expiresAt };
  } catch { return null; }
}

/** Explicit homepage selection is a fresh, unconfirmed preference, never a quote. */
export function startHomeOrder(
  storage: Pick<Storage, "setItem" | "removeItem">,
  method: OrderMethod,
  now = Date.now(),
): boolean {
  if (!validMethod(method) || !Number.isSafeInteger(now) || now < 0 ||
      !Number.isSafeInteger(now + ORDER_CONTEXT_TTL_MS)) return false;
  try {
    storage.removeItem("mealdeck-checkout-fulfilment-v1");
    storage.removeItem("mealdeck-checkout-postcode-draft-v1");
    storage.removeItem("mealdeck-order-asap-v1");
    storage.setItem(ORDER_CONTEXT_KEY, encodeOrderContext(method, false, now));
    return true;
  } catch { return false; }
}
