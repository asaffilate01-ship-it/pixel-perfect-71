import { useSyncExternalStore } from "react";

const starts = Date.parse("2026-12-03T00:00:00Z");
const ends = Date.parse("2026-12-04T00:00:00Z");
export const deliveryHoldNotice = "Delivery is unavailable on Thursday 3 December 2026. Please choose pickup or kerbside.";

export function deliveryHoldActive(now = Date.now()) {
  return now >= starts && now < ends;
}

// Presentation only. The live ordering channel controls quotes and payments.
function subscribe(notify: () => void) {
  const now = Date.now();
  const timers = [starts, ends]
    .filter(boundary => boundary > now && boundary - now <= 2147483647)
    .map(boundary => window.setTimeout(notify, boundary - now + 1));
  document.addEventListener("visibilitychange", notify);
  return () => {
    timers.forEach(timer => window.clearTimeout(timer));
    document.removeEventListener("visibilitychange", notify);
  };
}
export function useDeliveryHold() {
  return useSyncExternalStore(subscribe, deliveryHoldActive, deliveryHoldActive);
}
