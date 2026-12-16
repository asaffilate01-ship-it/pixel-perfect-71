import { StAlbansEntry } from "./st-albans-entry";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Bike, Clock3, MapPin, Package, Store } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { BrandLogoGrid } from "@/components/marketing/brand-logo-grid";
import { LocalMenuDiscovery } from "@/components/marketing/local-menu-discovery";
import { MarketplacePresence } from "@/components/marketing/marketplace-presence";
import { marketingBrands, cafe1Brand } from "@/lib/marketing-brands";
import { getLaunchMenuBrand } from "@/lib/launch-menu-catalogue";
import cafe1Logo from "@/assets/cafe1-logo.png";
import { MealDeckLogo } from "@/components/mealdeck-logo";
import heroLuton from "@/assets/hero-luton.jpg";
import heroStAlbans from "@/assets/hero-stalbans.jpg";
import heroTable from "@/assets/hero-table.jpg";
import { MEALDECK_BUSINESS } from "@/lib/business-identity";

type Props = {
  town: string;
  intro: string;
  hours: string;
  fulfilment: string;
  areas: string[];
  includeCafe1: boolean;
  faqs: { q: string; a: string }[];
};

export function LocationPage({
  town,
  intro,
  hours,
  fulfilment,
  areas,
  includeCafe1,
  faqs,
}: Props) {
  const isLuton = town.toLowerCase() === "luton";
  const isStAlbans = town.toLowerCase() === "st albans";
  const heroImage = isLuton ? heroLuton : isStAlbans ? heroStAlbans : heroTable;
  const displayedBrands = isLuton
    ? marketingBrands.filter((brand) => !!getLaunchMenuBrand(brand.id))
    : isStAlbans
      ? marketingBrands.filter((b) =>
          [
            "paratique",
            "tavo-chicken",
            "loadd",
            "icova",
            "vyta",
            "moktl",
            "tarka-box",
            "skorch",
            "pastarivo",
            "nusara",
            "rise-and-griddle",
            "souvano",
          ].includes(b.id),
        )
      : includeCafe1
        ? [...marketingBrands, cafe1Brand]
        : marketingBrands;

  return (
    <div className="md-marketing-shell">
      <SiteHeader />
      <main>
        <section
          className="md-location-hero"
          style={{ ["--md-location-hero-img" as string]: `url(${heroImage})` }}
        >
          <div className="md-location-hero-shade" aria-hidden="true" />
          <div>
            <p className="md-kicker">
              MealDeck {town} ·{" "}
              {isLuton
                ? "Local takeaway kitchen"
                : isStAlbans &&
                    import.meta.env.VITE_ST_ALBANS_ENTRY === "enabled"
                  ? "Café 1 kitchen"
                  : "Coming soon"}
            </p>
            <h1>
              {isLuton ? "Food in Luton." : "Different cuisines."}
              <br />
              <span>{isLuton ? "Every craving." : `One ${town} order.`}</span>
            </h1>
            <p>{intro}</p>
            <div className="md-location-meta">
              <span>
                <Clock3 /> {isLuton ? "Opening hours:" : "Planned hours:"}{" "}
                {hours}
              </span>
              <span>
                <Bike />{" "}
                {isLuton
                  ? "Collection · Kerbside · Free local delivery"
                  : fulfilment}
              </span>
            </div>
            <div className="md-hero-actions">
              {isStAlbans ? (
                <StAlbansEntry />
              ) : (
                <Link to="/menus" className="md-btn md-btn-yellow">
                  {isLuton
                    ? "Browse Luton’s menus"
                    : "Browse current Luton menus"}{" "}
                  <ArrowRight />
                </Link>
              )}
              {!isLuton && !isStAlbans ? (
                <Link
                  to="/"
                  hash="brands"
                  className="md-btn md-btn-outline-light"
                >
                  See the full brand deck
                </Link>
              ) : null}
            </div>
            {isLuton ? <MarketplacePresence /> : null}
          </div>
          <div className="md-location-hero-card">
            <span className="md-location-card-corner md-location-card-corner-tl">
              {town[0]}
              <i>♦</i>
            </span>
            <span className="md-location-card-corner md-location-card-corner-br">
              {town[0]}
              <i>♦</i>
            </span>
            <MealDeckLogo decorative className="md-location-card-emblem" />
            <strong>{town}</strong>
            <span>{MEALDECK_BUSINESS.tagline}</span>
          </div>
        </section>

        <section className="md-section md-section-cream">
          <div className="md-section-heading md-section-heading-split">
            <div>
              <p className="md-kicker md-kicker-red">
                {isLuton ? "The Luton menus" : "The future MealDeck collection"}
              </p>
              <h2>
                {isLuton
                  ? "Five brands. One kitchen."
                  : "More flavours to come."}
              </h2>
              <p>
                {isLuton
                  ? `Order Skorch smash burgers, Tavo chicken wings and tenders, Souvano Greek and Turkish food, Load’d loaded fries and mac and cheese, and Moktl mocktails for Luton eligible free local delivery, collection or kerbside. Availability is confirmed at checkout. More brands join a future deck.`
                  : isStAlbans
                    ? "Planned for St Albans from 4 January 2027. Individual items and prices will be confirmed before opening."
                    : `The ${town} line-up and opening date will be confirmed separately; this is the wider brand collection.`}
              </p>
            </div>
          </div>
          {isLuton ? <LocalMenuDiscovery /> : null}
          {isStAlbans ? (
            <div
              id="local-menus"
              className="md-brand-grid md-brand-grid-launch"
            >
              {[
                ...displayedBrands,
                {
                  id: "dulcis",
                  name: "Dulcis",
                  category: "Cakes and desserts",
                  logo: "https://dulciscakes.com/__l5e/assets-v1/e43c96ff-b4ae-4673-b7e4-aab8279ededd/dulcis-logo-transparent.png",
                },
              ].map((b) => (
                <article className="md-brand-tile" key={b.id}>
                  <div className="md-brand-logo-wrap">
                    <img
                      loading="lazy"
                      alt=""
                      src={b.logo}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.hidden = true;
                      }}
                    />
                  </div>
                  <div className="md-brand-tile-meta">
                    <strong>{b.name}</strong>
                    <span>{b.category}</span>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <BrandLogoGrid brands={displayedBrands} />
          )}

          {includeCafe1 ? (
            <div className="md-cafe1-callout">
              <img src={cafe1Logo} alt="Café1" />
              <div>
                <p className="md-kicker md-kicker-red">
                  Eating in at Crown Court?
                </p>
                <h3>Café 1 St Albans</h3>
                <p>
                  <a href="https://cafe1stalbans.co.uk/">Visit Café 1</a> for
                  counter service, dine-in and court orders.
                </p>
              </div>
            </div>
          ) : null}
        </section>

        <section className="md-location-info-grid">
          <article className="md-location-info-panel md-location-info-panel-dark">
            <MapPin />
            <p className="md-kicker">
              {isLuton ? "Collection location" : "Planned service areas"}
            </p>
            <h2>Local first.</h2>
            <p>
              {isLuton
                ? "Collection and kerbside at 314–318 Selbourne Road · Free delivery within 4 km of LU4 8NU on £15+ after discounts, when offered at checkout"
                : areas.join(" · ")}
            </p>
          </article>
          <article className="md-location-info-panel md-location-info-panel-red">
            <Store />
            <p className="md-kicker md-kicker-light">
              {isLuton ? "Order online" : "Coming soon"}
            </p>
            <h2>
              {isLuton ? "Collection · Kerbside · Free delivery" : fulfilment}
            </h2>
            <p>
              {isLuton
                ? "Order from the five Luton menus for free local delivery, collection or kerbside. Eligible direct delivery is within 4 km of LU4 8NU, for orders of £15 or more after discounts; checkout confirms postcode, kitchen and driver availability. The delivery estimate is normally within 60 minutes. Member loyalty requires a verified account."
                : `${town} is coming in a future deck. Luton ordering is available when its kitchen is open; no orders are accepted here yet.`}
            </p>
          </article>
        </section>

        {isLuton ? (
          <section className="md-collection-location">
            <div>
              <p className="md-kicker md-kicker-light">
                Luton · Delivery / collection / kerbside
              </p>
              <h2>314–318 Selbourne Road, Luton, LU4 8NU</h2>
              <p>
                Free local delivery is offered within 4 km of LU4 8NU for £15+
                after discounts when available at checkout. Collection and
                kerbside remain options during kitchen opening hours.
              </p>
            </div>
            <div className="md-collection-icons">
              <span>
                <Package /> Pickup
              </span>
              <span>
                <MapPin /> Kerbside
              </span>
              <span>
                <Bike /> Free delivery · 4 km
              </span>
            </div>
          </section>
        ) : isStAlbans ? (
          <section className="md-collection-location">
            <div>
              <p className="md-kicker md-kicker-light">St Albans</p>
              <h2>
                Café1 · St Albans Crown Court, 6 Bricket Road, St Albans, AL1
                3JU
              </h2>
              <p>
                Pickup and delivery are planned from 4 January 2027. No St
                Albans orders are being taken yet.
              </p>
            </div>
            <div className="md-collection-icons">
              <span>
                <Bike /> MealDeck delivery coming soon
              </span>
            </div>
          </section>
        ) : null}

        <section className="md-section md-section-cream">
          <div className="md-section-heading">
            <p className="md-kicker md-kicker-red">{town} FAQs</p>
            <h2>Useful before you order.</h2>
          </div>
          <div className="md-faq-list">
            {faqs.map((faq) => (
              <details key={faq.q}>
                <summary>{faq.q}</summary>
                <p>{faq.a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
