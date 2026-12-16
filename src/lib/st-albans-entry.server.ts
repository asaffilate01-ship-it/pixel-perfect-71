import { createHmac, randomUUID } from "node:crypto";
import { serviceWindow } from "./st-albans";

// Only public St Albans traffic. No payment, customer data or court credentials cross sites.
export function kitchenEntry(secret: string, now = new Date()) {
  if (secret.length < 32 || !serviceWindow(now)) return null;
  const body = "st-albans." + now.getTime() + "." + randomUUID();
  const mac = createHmac("sha256", secret).update(body).digest("hex");
  return (
    "https://cafe1stalbans.co.uk/api/public/st-albans?entry=" + body + "." + mac
  );
}
