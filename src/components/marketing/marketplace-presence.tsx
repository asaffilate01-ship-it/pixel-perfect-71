import { ArrowUpRight } from "lucide-react";
import { MEALDECK_LUTON_MARKETPLACE_LISTINGS } from "@/lib/mealdeck-marketplace-listings";

export function MarketplacePresence() {
  return (
    <section className="md-marketplace-presence" aria-label="Luton delivery apps">
      <p>Also available on</p>
      <ul>
        {MEALDECK_LUTON_MARKETPLACE_LISTINGS.map(({ id, name, orderUrl }) => (
          <li key={id}>
            {orderUrl ? (
              <a
                className="md-marketplace-chip"
                href={orderUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Order MealDeck Luton on ${name} (opens in a new tab)`}
              >
                {name} <ArrowUpRight aria-hidden="true" />
              </a>
            ) : (
              <span className="md-marketplace-chip">{name}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
