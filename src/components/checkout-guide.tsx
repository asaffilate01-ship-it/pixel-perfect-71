import { ArrowDown } from "lucide-react";
import { useEffect, useState } from "react";
import { formatLaunchMenuPrice } from "@/lib/launch-menu-display-prices";
import { checkoutDestination, goToCheckoutSection, type GuideProps } from "@/lib/checkout-guide";

export function CheckoutGuide(props: GuideProps) {
  const [section, action] = checkoutDestination(props);
  const [atBasket, setAtBasket] = useState(false);
  useEffect(() => {
    const basket = document.getElementById("checkout-basket");
    if (!basket || !("IntersectionObserver" in window)) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        setAtBasket(entry.isIntersecting || entry.boundingClientRect.bottom <= 0);
      },
      { rootMargin: "0px 0px -100px 0px" },
    );
    observer.observe(basket);
    return () => observer.disconnect();
  }, []);
  if (section === "basket" && atBasket) return null;
  return (
    <nav className="md-checkout-guide" aria-label="Checkout shortcuts">
      <button type="button" onClick={() => goToCheckoutSection("basket")}>
        <small>
          {props.count} {props.count === 1 ? "item" : "items"} ·{" "}
          {props.quoted ? "Total" : "Subtotal"}
        </small>
        <strong>
          {props.amount === null ? "View basket" : formatLaunchMenuPrice(props.amount)}
        </strong>
      </button>
      <button type="button" onClick={() => goToCheckoutSection(section)}>
        {action} <ArrowDown size={17} aria-hidden="true" />
      </button>
    </nav>
  );
}
