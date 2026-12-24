import { FestiveBanner } from "@/components/marketing/festive";
import { useEffect, useState } from "react";
import { MEALDECK_OFFERS } from "@/lib/mealdeck-offers";
import { createFileRoute, Link, useRouterState } from "@tanstack/react-router";
import { ArrowRight, Bike, CarFront, Gift, MapPin, ShoppingBag } from "lucide-react";
import { MunchboxCinemaBanner } from "@/components/marketing/munchbox-cinema-banner";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { seo } from "@/lib/seo";
import "@/styles.mealdeck-offers.css";

export const Route = createFileRoute("/offers")({
  head: () =>
    seo({
      title: "MealDeck member benefits & loyalty | Offers",
      description:
        "Verified MealDeck members earn one loyalty point per complete £1 paid after discounts on eligible orders. Browse current menus and member benefits.",
      path: "/offers",
    }),
  component: OffersPage,
});

// Only historical terms links should display this expired campaign.
// Fragments are client-only, so keep the server and initial render identical.
function ArchivedMilkCakeTerms() {
  const hash = useRouterState({ select: (state) => state.location.hash });
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (mounted && hash === "sunday-milk-cake") document.getElementById(hash)?.scrollIntoView();
  }, [mounted, hash]);
  const offer = MEALDECK_OFFERS.find((entry) => entry.id === "sunday-milk-cake");
  if (!mounted || !offer || hash !== offer.id) return null;
  return (
    <section id="sunday-milk-cake" className="md-offers-detail scroll-mt-28" aria-labelledby="past-cake-title">
      <h2 id="past-cake-title">Expired milk cake offer · {offer.dateLabel}</h2>
      <p>This offer has ended. These terms apply only to orders from that date.</p>
      <ul>{offer.terms.map((term) => <li key={term}>{term}</li>)}</ul>
    </section>
  );
}

function OffersPage() {
  return (
    <div className="md-marketing-shell">
      <SiteHeader />
      <main className="md-offers-page">
        <div className="md-offers-page-inner">
          <FestiveBanner offers />
          <MunchboxCinemaBanner showResult />
          <header className="md-offers-page-heading">
            <p className="md-current-offers-kicker">MealDeck · Member benefits</p>
            <h1>
              More to enjoy.
              <br />
              <span>Every order counts.</span>
            </h1>
            <p>
              Browse current menus, join MealDeck to earn loyalty points and check this page
              for current member offers.
            </p>
            <div className="md-offers-page-actions">
              <Link to="/account" className="md-btn md-btn-red">
                Register or view your points <ArrowRight size={18} aria-hidden="true" />
              </Link>
              <Link to="/menus" className="md-offers-text-link">
                Order from the menus <ArrowRight size={17} aria-hidden="true" />
              </Link>
            </div>
          </header>
          <ArchivedMilkCakeTerms />
          <div className="md-offers-details-grid">
            <section className="md-offers-detail" aria-labelledby="offers-loyalty-title">
              <p className="md-current-offers-kicker"><Gift size={16} aria-hidden="true" /> MealDeck membership</p>
              <h2 id="offers-loyalty-title">£1 paid = 1 loyalty point.</h2>
              <p>
                Registered members with a verified email earn one point
                for each complete £1 actually paid after discounts on eligible orders.
                You can view your balance in your account.
              </p>
              <p>
                Guest orders earn no points. Refunds, cancellations and disputes can remove
                points. Points cannot currently be redeemed for cash or purchases.
              </p>
              <p>
                Marketing messages are optional. Joining and earning points never require
                permission for promotional emails, WhatsApp, SMS or app alerts.
              </p>
              <Link to="/account" className="md-offers-text-link">
                My membership &amp; preferences <ArrowRight size={17} aria-hidden="true" />
              </Link>
            </section>
            <section className="md-offers-detail" aria-labelledby="offers-luton-title">
              <p className="md-current-offers-kicker"><MapPin size={16} aria-hidden="true" /> Luton</p>
              <h2 id="offers-luton-title">Order your favourites.</h2>
              <p>314–318 Selbourne Road, Luton, LU4 8NU.</p>
              <div className="md-offers-fulfilments">
                <span><ShoppingBag size={17} aria-hidden="true" /> Collection</span>
                <span><CarFront size={19} aria-hidden="true" /> Kerbside</span>
                <span><Bike size={18} aria-hidden="true" /> Local delivery</span>
              </div>
              <p className="md-offers-detail-small">
                Free direct delivery is offered within 3 miles of LU4 8NU for orders of £30 or more after discounts.
                {" "}Kitchen opening, menu availability and eligible fulfilment are confirmed at checkout.
                See the{" "}
                <Link to="/delivery-terms" className="md-offers-text-link">
                  delivery terms
                </Link>.
              </p>
              <Link to="/menus" className="md-offers-text-link">
                Browse current menus <ArrowRight size={17} aria-hidden="true" />
              </Link>
            </section>
          </div>
          <p className="md-offers-page-note">
            Limited-time offers will appear here with their own published dates and conditions.
          </p>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
