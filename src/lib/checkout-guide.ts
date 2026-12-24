export type GuideProps = {
  count: number;
  amount: number | null;
  quoted: boolean;
  method: "pickup" | "curbside" | "delivery" | null;
  available: boolean;
  validTime: boolean;
  belowMinimum: boolean;
  identified: boolean;
  detailsReady: boolean;
};

// Navigation only. The existing form owns every validation and payment action.
export function checkoutDestination(p: GuideProps): [string, string] {
  if (!p.method || !p.available) return ["method", "Choose method"];
  if (!p.validTime) return ["time", "Choose time"];
  if (p.belowMinimum) return ["method", "Check minimum"];
  if (!p.identified) return ["details", "Your details"];
  if (!p.detailsReady)
    return ["destination", p.method === "delivery" ? "Delivery address" : "Car details"];
  return ["basket", p.quoted ? "Check order" : "Review basket"];
}

export function goToCheckoutSection(section: string) {
  const target = document.getElementById("checkout-" + section);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "start" });
}
