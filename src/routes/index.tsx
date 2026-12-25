import { FestiveBanner } from "@/components/marketing/festive";
import { deliveryHoldNotice, useDeliveryHold } from "@/lib/mealdeck-delivery-hold";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { startHomeOrder, type OrderMethod } from "@/lib/mealdeck-order-session";
import {
  ArrowRight,
  BadgePoundSterling,
  Bike,
  CarFront,
  Check,
  Clock3,
  Gamepad2,
  MapPin,
  MessageCircle,
  Package,
  Phone,
  Share2,
  ShoppingBasket,
  Smartphone,
  Sparkles,
  Star,
  Users,
  WalletCards,
} from "lucide-react";
import { MunchboxCinemaBanner } from "@/components/marketing/munchbox-cinema-banner";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { BrandLogoGrid } from "@/components/marketing/brand-logo-grid";
import { LocalMenuDiscovery } from "@/components/marketing/local-menu-discovery";
import { RotatingBrandDeck } from "@/components/marketing/rotating-brand-deck";
import { OfferDiscovery } from "@/components/marketing/offer-discovery";
import { MarketplacePresence } from "@/components/marketing/marketplace-presence";
import { MealDeckLogo } from "@/components/mealdeck-logo";
import { useOwnDriverAvailability } from "@/components/own-driver-offer-banner";
import { useCustomerEntryPolicy } from "@/components/use-customer-entry-policy";
import { suitArtwork } from "@/lib/food-suit-artwork";
import { ldScript, orgJsonLd, seo, SITE_DESCRIPTION } from "@/lib/seo";
import { MEALDECK_BUSINESS } from "@/lib/business-identity";
import { GAME_CATALOGUE } from "@/lib/dishbee-play";

export const Route = createFileRoute("/")({
  head: () => ({
    ...seo({
      title: "MealDeck Luton | Smash Burgers, Wings & Loaded Fries",
      description: SITE_DESCRIPTION,
      path: "/",
    }),
    scripts: [ldScript(orgJsonLd)],
  }),
  component: LandingPage,
});

const directBenefits = [
  { icon: ShoppingBasket, title: "One basket", copy: "Mix dishes from different MealDeck brands." },
  {
    icon: Package,
    title: "One collection",
    copy: "Collect your favourites together from our Luton kitchen.",
  },
  {
    icon: Users,
    title: "Packed your way",
    copy: "Food grouped by name so everyone gets their own choices.",
  },
  {
    icon: WalletCards,
    title: "Group order planning",
    copy: "Check availability before creating a shared order or requesting separate payments.",
  },
  {
    icon: Star,
    title: "Member loyalty points",
    copy: "Verified members earn one point per complete £1 paid after discounts on eligible orders.",
  },
  {
    icon: MapPin,
    title: "Order status updates",
    copy: "Follow kitchen progress and delivery handover. No live GPS tracking.",
  },
];

const steps = [
  {
    n: "01",
    title: "Choose your order method",
    copy: "Choose delivery within our eligible 3-mile Luton area, collection or kerbside. Checkout confirms availability.",
  },
  { n: "02", title: "Mix your cuisines", copy: "Build one basket from different MealDeck brands." },
  {
    n: "03",
    title: "Check it. Make it yours.",
    copy: "Review every item and extra, choose cutlery or numbered bags, then pay securely.",
  },
  {
    n: "04",
    title: "Follow your order",
    copy: "See when it is accepted, preparing and ready. Give your collection code to the team at handover.",
  },
];

function HomeOrderEntry({ deliveryLive, hold }: { deliveryLive: boolean; hold: boolean }) {
  const options = [
    { method: "delivery", title: "Delivery", detail: deliveryLive ? "Check your postcode" : "Check delivery availability", Icon: Bike },
    { method: "pickup", title: "Pickup", detail: "Collect at the counter", Icon: Package },
    { method: "curbside", title: "Kerbside", detail: "Collect by your car", Icon: CarFront },
  ] as const;
  function choose(event: MouseEvent<HTMLAnchorElement>, method: OrderMethod) {
    // Modified clicks and new tabs retain normal link behaviour. Storage is
    // optional: the destination will still show its ordinary order gate.
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    try { startHomeOrder(window.sessionStorage, method); } catch { /* Show the normal gate. */ }
  }
  return (
    <section className="md-home-order-entry" aria-label="Start your order">
      <div className="md-home-order-title">
        <h2>Start your order</h2>
        <Link to="/menus" hash="browse-menu">Browse menus <ArrowRight aria-hidden="true" size={16} /></Link>
      </div>
      <p>{hold ? deliveryHoldNotice : "Luton · Choose how to get your order"}</p>
      <div className="md-home-order-methods">
        {options.filter(option => option.method !== "delivery" || !hold).map(({ method, title, detail, Icon }) => (
          <Link key={method} to="/menus" onClick={(event) => choose(event, method)} className="md-home-order-method">
            <Icon aria-hidden="true" />
            <strong>{title}</strong>
            <small>{detail}</small>
            <ArrowRight className="md-home-order-arrow" aria-hidden="true" />
          </Link>
        ))}
      </div>
    </section>
  );
}

function LandingPage() {
  const entryPolicy = useCustomerEntryPolicy();
  const hold = useDeliveryHold();
  const available = useOwnDriverAvailability();
  const deliveryLive = available && !hold;
  const groupOrderingOpen =
    !!entryPolicy &&
    Date.parse(entryPolicy.serverNow) >= Date.parse(entryPolicy.registrationResumesAt);
  return (
    <div className="md-marketing-shell">
      <SiteHeader />
      <main>
        <FestiveBanner popup />
        <MunchboxCinemaBanner />
        <section className="md-hero">
          <div className="md-hero-pattern" aria-hidden="true" />
          <div className="md-hero-inner">
            <div className="md-hero-copy">
              <p className="md-kicker">
                {hold ? "MealDeck · Luton pickup & kerbside" : "MealDeck · Luton delivery, collection & kerbside"}
              </p>
              <h1>
                One basket. One payment.
                <br />
                <span>{deliveryLive ? "One delivery." : "One collection."}</span>
              </h1>
              <HomeOrderEntry deliveryLive={deliveryLive} hold={hold} />
              <p className="md-hero-lead">
                Let everyone choose from five Luton menus. Mix Skorch burgers, Tavo chicken,
                Souvano grills, Load’d fries and Moktl mocktails in one family order.
                {deliveryLive ? " Check your postcode for local delivery." : " Delivery is subject to availability."}
              </p>
              <p className="md-hero-foods">
                Smash burgers · Chicken wings · Loaded fries · Doner · Mocktails · Milk cake
              </p>
              <p className="md-hero-tagline">{MEALDECK_BUSINESS.tagline}</p>
              <div className="md-hero-actions">
                <Link to="/menus" className="md-btn md-btn-yellow">
                  Order from our menus <ArrowRight />
                </Link>
              </div>
              <MarketplacePresence />
              {!hold && <p className="md-hero-soon">
                Free direct delivery within 3 miles of LU4 8NU on £30+ after discounts, subject to postcode and live availability checks.
              </p>}
              <div className="md-hero-proof">
                <span>
                  <Check /> Mix brands
                </span>
                <span>
                  <Clock3 /> Order during opening hours
                </span>
                <span>
                  <Gamepad2 /> Free games open
                </span>
              </div>
            </div>
            <RotatingBrandDeck />
          </div>
        </section>


        <section className="md-direct-strip" aria-label="Why order direct">
          <div className="md-direct-strip-title">
            <span>ORDER DIRECT.</span>
            <strong>
              Five menus. One order.{" "}
              {hold ? "Pickup and kerbside in Luton." : "Free Luton local delivery (3 miles, £30+), collection and kerbside."}
            </strong>
          </div>
          <div className="md-direct-grid">
            {directBenefits.map(({ icon: Icon, title, copy }) => (
              <article key={title}>
                <Icon />
                <div>
                  <h2>{title}</h2>
                  <p>{copy}</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section id="brands" className="md-section md-section-cream">
          <div className="md-section-heading md-section-heading-split">
            <div>
              <p className="md-kicker md-kicker-red">Our brands. Your cravings.</p>
              <h2>Five menus. One basket.</h2>
              <p>
                Find your Luton takeaway favourites, from beef smash burgers and chicken wings to
                loaded fries, doner and mocktails. Mix your picks for {hold ? "pickup or kerbside." : "eligible free local delivery, collection or kerbside."} Checkout confirms availability.
              </p>
            </div>
            <Link to="/menus" className="md-btn md-btn-red">
              Explore our menus <ArrowRight />
            </Link>
          </div>
          <LocalMenuDiscovery />
          <BrandLogoGrid />
        </section>

        <OfferDiscovery />

        <section id="how" className="md-section md-section-cream">
          <div className="md-section-heading">
            <p className="md-kicker md-kicker-red">How MealDeck works</p>
            <h2>Shuffle less. Eat better.</h2>
            <p>Keep the ordering journey simple even when everyone wants something different.</p>
          </div>
          <div className="md-step-grid">
            {steps.map((step) => (
              <article key={step.n} className="md-step-card">
                <span>{step.n}</span>
                <h3>{step.title}</h3>
                <p>{hold && step.n === "01" ? "Choose pickup or kerbside from our Luton kitchen." : step.copy}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="md-feature-split">
          <article className="md-feature-panel md-feature-panel-red">
            <div className="md-feature-icon">
              <Users />
            </div>
            <p className="md-kicker md-kicker-light">Ordering with friends?</p>
            <h2>One room. Everyone’s favourites.</h2>
            {!groupOrderingOpen && (
              <p>
                <strong>Group ordering is subject to live checkout availability</strong>
              </p>
            )}
            <ul>
              <li>
                <Share2 /> Create a room and invite your group
              </li>
              <li>
                <ShoppingBasket /> Everyone joins and chooses their food
              </li>
              <li>
                <WalletCards /> Pay for your own items, or one person pays
              </li>
              <li>
                <Package /> One kitchen order, packed by name
              </li>
            </ul>
            <p>
              Invitations have a 3-minute joining window. Once everyone in the room is ready, the
              organiser locks the choices. The fully paid order goes to the kitchen together, with
              an itemised bill for each person.
            </p>
            <Link to="/group-order" className="md-btn md-btn-yellow">
              {groupOrderingOpen ? "Check group order availability" : "Group ordering availability"}{" "}
              <ArrowRight />
            </Link>
          </article>

          <article className="md-feature-panel md-feature-panel-cream">
            <div className="md-feature-icon md-feature-icon-dark">
              <BadgePoundSterling />
            </div>
            <p className="md-kicker md-kicker-red">Why order direct?</p>
            <h2>One MealDeck journey instead of separate aggregator baskets.</h2>
            <p>
              Keep brands, offers, loyalty, payments and tracking together. The food stays familiar;
              the journey becomes simpler.
            </p>
            <div className="md-mini-proof-grid">
              <span>
                <Check /> MealDeck-only offers
              </span>
              <span>
                <Check /> Optional offer updates
              </span>
              <span>
                <Check /> One checkout
              </span>
              <span>
                <Check /> One collection
              </span>
            </div>
          </article>
        </section>

        <section className="md-section md-section-black md-fulfilment-section">
          <div className="md-section-heading md-section-heading-light">
            <p className="md-kicker">
              MealDeck ordering ·{" "}
              {hold ? "Pickup & kerbside" : "Delivery, collection & kerbside"}
            </p>
            <h2>
              {hold ? "Pick up at the counter or by your car." : "Free delivery, collection or kerbside. Your choice."}
            </h2>
          </div>
          <div className="md-fulfilment-grid">
            {!hold && <article>
              <Bike />
              <h3>{deliveryLive ? "Free local delivery · Available now" : "Free local delivery · Check availability"}</h3>
              <p>
                MealDeck offers free own-driver delivery within 3 miles of LU4 8NU for £30+ after discounts. The kitchen and driver must be accepting deliveries at checkout. The order page shows progress; live driver GPS tracking is not yet available.
              </p>
            </article>}
            <article>
              <Package />
              <h3>Pickup</h3>
              <p>Order ahead and collect using your order reference.</p>
            </article>
            <article>
              <MapPin />
              <h3>Kerbside collection</h3>
              <p>Collect without leaving your vehicle where the service is offered.</p>
            </article>
          </div>
          <div className="md-channels">
            <p className="md-kicker md-kicker-light">Order your way</p>
            <h3>Every route leads to a full deck.</h3>
            <div className="md-channels-grid">
              <article>
                <span className="md-channels-suit">♣</span>
                <MessageCircle />
                <h4>WhatsApp ordering</h4>
                <p>Coming soon.</p>
              </article>
              <article>
                <span className="md-channels-suit">♦</span>
                <Share2 />
                <h4>Website</h4>
                <p>The complete deck, no download.</p>
              </article>
              <article>
                <span className="md-channels-suit">♥</span>
                <Phone />
                <h4>Phone</h4>
                <p>Phone ordering coming soon.</p>
              </article>
              <article>
                <span className="md-channels-suit">♠</span>
                <Smartphone />
                <h4>On your phone</h4>
                <p>Order on mobile. Add MealDeck to your home screen.</p>
              </article>
            </div>
          </div>
          <div className="md-collection-band">
            <div>
              <p className="md-kicker md-kicker-light">
                {hold ? "Luton pickup / kerbside" : "Luton free delivery / pickup / kerbside"}
              </p>
              <h3>314–318 Selbourne Road, Luton, LU4 8NU</h3>
              <p>
                {hold ? "Order online during kitchen opening hours." : "Order online during kitchen opening hours. Free direct delivery within 3 miles with £30 payable after discounts, subject to live availability at checkout."}
              </p>
            </div>
            <Link to="/menus" className="md-btn md-btn-yellow">
              {deliveryLive ? "Order for delivery" : "Browse our menus"} <ArrowRight />
            </Link>
          </div>
        </section>

        <section id="locations" className="md-section md-section-cream">
          <div className="md-section-heading">
            <p className="md-kicker md-kicker-red">Locations</p>
            <h2>Your local MealDeck.</h2>
          </div>
          <div className="md-location-grid md-order-locations">
            <Link to="/luton" className="md-location-card">
              <span>Luton</span>
              <h3>Evening cravings, dealt together.</h3>
              <p>Order online · Collection and kerbside</p>
              <strong>
                Explore Luton <ArrowRight />
              </strong>
            </Link>
            <Link to="/st-albans" className="md-location-card">
              <span>St Albans</span>
              <h3>Weekday breakfast and lunch, one hand.</h3>
              <p>Coming soon · Opening date to be confirmed</p>
              <strong>
                Explore St Albans <ArrowRight />
              </strong>
            </Link>
            <Link to="/bedford" className="md-location-card">
              <span>Bedford</span>
              <h3>Coming soon to a table near you.</h3>
              <p>Coming in a future deck · Launch date to follow</p>
              <strong>
                Explore Bedford <ArrowRight />
              </strong>
            </Link>
          </div>
        </section>

        <section className="md-section md-soon">
          <div className="md-section-heading md-section-heading-light md-section-heading-split">
            <div>
              <p className="md-kicker md-kicker-light">Dealing new hands soon</p>
              <h2>The deck keeps growing.</h2>
            </div>
            <p>
              More cities are in the shuffle. MealDeck is stacking its next hands across the UK.
            </p>
          </div>
          <div className="md-soon-grid">
            {(
              [
                { city: "London", rank: "A", suit: "burger", copy: "The ace up London's sleeve." },
                {
                  city: "Manchester",
                  rank: "2",
                  suit: "french-taco",
                  copy: "You're next up our sleeve.",
                },
                {
                  city: "Birmingham",
                  rank: "C",
                  suit: "chicken",
                  copy: "The deck is stacked in your favour.",
                },
                { city: "Leicester", rank: "H", suit: "cake", copy: "We're shuffling your way." },
                { city: "Bedford", rank: "3", suit: "burger", copy: "Consider yourself dealt in." },
                {
                  city: "Milton Keynes",
                  rank: "4",
                  suit: "french-taco",
                  copy: "A winning hand is on the table.",
                },
                {
                  city: "Cardiff",
                  rank: "5",
                  suit: "chicken",
                  copy: "Hold tight — the cards are warm.",
                },
                {
                  city: "Your city",
                  rank: "M",
                  suit: "cake",
                  copy: "Nominate it and we'll deal you in first.",
                },
              ] as const
            ).map(({ city, rank, suit, copy }) => (
              <article
                key={city}
                className={`md-soon-card${city === "Your city" ? " md-soon-card-wild" : ""}`}
              >
                <span className="md-soon-corner md-soon-corner-tl" aria-hidden="true">
                  <b>{rank}</b>
                  <img src={suitArtwork[suit]} alt="" />
                </span>
                <span className="md-soon-corner md-soon-corner-br" aria-hidden="true">
                  <b>{rank}</b>
                  <img src={suitArtwork[suit]} alt="" />
                </span>
                {city === "Your city" ? (
                  <MealDeckLogo decorative loading="lazy" className="md-soon-emblem" />
                ) : (
                  <img
                    src={suitArtwork[suit]}
                    alt=""
                    className="md-soon-emblem md-soon-emblem-food"
                    aria-hidden="true"
                  />
                )}
                <h3>{city}</h3>
                <p>{copy}</p>
              </article>
            ))}
          </div>
        </section>

        <section
          className="md-section md-section-cream md-franchise-home-promo"
          aria-labelledby="home-franchise-title"
        >
          <div>
            <p className="md-kicker md-kicker-red">Make it your business</p>
            <h2 id="home-franchise-title">
              One brand.
              <br />A few favourites.
              <br />
              The whole MealDeck.
            </h2>
            <p>
              Explore individual food franchises or the full MealDeck concept. Choose your brands
              and discuss a package for your existing kitchen or a new food business.
            </p>
            <Link to="/franchise" className="md-btn md-btn-red">
              Explore franchise options <ArrowRight aria-hidden="true" />
            </Link>
          </div>
          <div className="md-franchise-home-routes">
            <Link to="/franchise" search={{ package: "full" }}>
              <span>THE FULL CONCEPT</span>
              <strong>MealDeck, in full.</strong>
              <p>The shared portfolio, setup and support.</p>
              <ArrowRight aria-hidden="true" />
            </Link>
            <Link to="/franchise" search={{ package: "brands" }} hash="brands">
              <span>YOUR OWN COMBINATION</span>
              <strong>1, 2, 3… your choice.</strong>
              <p>Explore each brand. Add your favourites.</p>
              <ArrowRight aria-hidden="true" />
            </Link>
          </div>
        </section>

        <section className="md-final-cta">
          <Sparkles />
          <p className="md-kicker md-kicker-light">Different cuisines. One checkout.</p>
          <h2>Ready to play your cravings right?</h2>
          <p>
            Verified registered members earn one loyalty point per complete £1 paid after
            discounts on eligible orders.
            Guest orders earn none; marketing updates are optional.
          </p>
          <div>
            <Link to="/menus" className="md-btn md-btn-yellow">
              Order now <ArrowRight aria-hidden="true" />
            </Link>
            <Link to="/play/daily" className="md-btn md-btn-outline-light">
              Try today’s free puzzle <Gamepad2 aria-hidden="true" />
            </Link>
          </div>
          <p>
            A fresh challenge every day.{" "}
            <Link to="/play">Explore all {GAME_CATALOGUE.length} free food games</Link>.
          </p>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
