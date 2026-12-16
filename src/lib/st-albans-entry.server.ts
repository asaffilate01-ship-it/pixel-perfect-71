import { createHmac } from "node:crypto";
import { serviceWindow } from "./st-albans";
import { menu, payment, receipt, type Operation } from "./st-albans-contract";
// This is a server-to-server kitchen connection. No browser redirects or Luton fallback.
export async function requestKitchen(
  input: Operation,
  env: Record<string, string | undefined>,
  send = fetch,
  now = new Date(),
) {
  const key = env.ST_ALBANS_KITCHEN_KEY;
  if (
    env.MEALDECK_STA_ENABLED !== "true" ||
    !key ||
    key.length < 32 ||
    (input.action !== "status" && !serviceWindow(now))
  )
    return null;
  const body = JSON.stringify(input),
    time = String(+now);
  const signature = createHmac("sha256", key)
    .update("st-albans.v2." + time + "." + body)
    .digest("hex");
  try {
    const res = await send("https://cafe1stalbans.co.uk/api/public/st-albans", {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      body,
      headers: {
        "content-type": "application/json",
        "x-sta-time": time,
        "x-sta-signature": signature,
      },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (input.action === "menu")
      return { kind: "menu" as const, value: menu.parse(data) };
    if (input.action === "status")
      return { kind: "status" as const, value: payment.parse(data) };
    const result = receipt.parse(data);
    return result.total === input.expected
      ? { kind: "pay" as const, value: result }
      : null;
  } catch {
    return null;
  }
}
