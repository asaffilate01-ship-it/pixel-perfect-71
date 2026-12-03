import { useEffect, useRef } from "react";
import { Link } from "@tanstack/react-router";
import { useCinemaPromotion } from "./use-cinema-promotion";
import "@/styles.mealdeck-cinema-banner.css";

const entryHeadline = "Buy either LOAD’D Munch Box as part of your order";

const orderChannelNotice = "Only orders placed directly on mealdeck.co.uk qualify. Orders through third-party delivery apps are excluded.";

let shownInDocument = false;

function PromotionSocialLinks() {
  return (
    <p>
      Follow, like and share <strong>@mealdeckofficial</strong> on{" "}
      <a className="underline" href="https://www.tiktok.com/@mealdeckofficial">
        TikTok
      </a>{" "}
      and{" "}
      <a className="underline" href="https://www.instagram.com/mealdeckofficial/">
        Instagram
      </a>
      .
    </p>
  );
}

function CinemaArtwork() {
  return <img className="md-cinema-art" src="/promos/munchbox-tickets.webp"
    width={1200} height={800} alt="MealDeck Avengers: Doomsday ticket giveaway" />;
}

function CinemaPopup({ teaser }: { teaser: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const key = "mealdeck.cinema.20261203.shown";
    let seen = shownInDocument;
    try {
      seen ||= sessionStorage.getItem(key) === "1";
    } catch {
      /* private browsing */
    }
    if (seen && !el.open) return;
    if (!el.open) el.showModal();
    shownInDocument = true;
    try {
      sessionStorage.setItem(key, "1");
    } catch {
      /* in-memory fallback */
    }
    const timer = window.setTimeout(() => el.close(), 15000);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <dialog ref={dialog} className="md-cinema-modal" aria-labelledby="cinema-popup-title">
      <div className="md-cinema-modal-header">
        <div>
          <strong className="block">{entryHeadline}</strong>
          <p>{orderChannelNotice}</p>
          <span>{teaser ? "Entries open at midnight on 3 December" : "Enter 3–6 December"}</span>
        </div>
        <button type="button" autoFocus aria-label="Close promotion" className="md-cinema-dismiss"
          onClick={() => dialog.current?.close()}>×</button>
      </div>
      <div className="md-cinema-popup-details">
        <h2 id="cinema-popup-title">Win two Avengers: Doomsday tickets</h2>
        <p>Cineworld Luton · 16 December 2026 at 7:20pm</p>
        <p>Sign in before ordering. Each qualifying paid order earns one entry.</p>
        <p>Live draw on TikTok @mealdeckofficial · 7 December at 7pm UK time</p>
      </div>
      <Link to="/menus" search={{ brand: "loadd", section: "munch-boxes" }}
        className="md-cinema-poster-link" aria-label="Order a LOAD’D Munch Box"
        onClick={() => dialog.current?.close()}>
        <CinemaArtwork />
        <span>Order a Munch Box →</span>
      </Link>
    </dialog>
  );
}

export function MunchboxCinemaBanner({ compact = false }: { compact?: boolean }) {
  const promo = useCinemaPromotion();
  if (!promo?.approved || promo.phase === "hidden") return null;
  const draw = <a href="https://www.tiktok.com/@mealdeckofficial">TikTok @mealdeckofficial</a>;
  if (promo.phase === "ended")
    return (
      <section className="md-cinema-promo-closed">
        <h2>Avengers: Doomsday ticket draw</h2>
        {promo.winner ? (
          <p>
            Winning raffle reference <strong>{promo.winner}</strong>. Email{" "}
            <a href="mailto:info@mealdeck.co.uk">info@mealdeck.co.uk</a>{" "}
            {promo.claimBy
              ? "by " +
                new Intl.DateTimeFormat("en-GB", {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: "Europe/London",
                }).format(new Date(promo.claimBy)) +
                " UK time"
              : "within 48 hours of the draw"}{" "}
            to claim your pair of tickets.
          </p>
        ) : (
          <p>
            Entries are closed. Watch the live draw on 7 December at 7pm on {draw}. The winning code
            will appear here.
          </p>
        )}
      </section>
    );
  return (
    <>
      <CinemaPopup teaser={promo.phase === "teaser"} />
      {compact ? (
        <aside className="md-cinema-strip">
          <CinemaArtwork />
          <div className="md-cinema-strip-copy">
            <strong>{entryHeadline}</strong>
            <p>Sign in and order 3–6 December for a chance to win two Avengers: Doomsday tickets. Cineworld Luton · 16 December, 7:20pm.</p>
            <p>{orderChannelNotice}</p>
          </div>
          <div className="md-cinema-strip-actions"><Link to="/menus" search={{ brand: "loadd", section: "munch-boxes" }}>
            Order a Munchbox →
          </Link>
          <Link to="/offers">Draw details</Link></div>
          <PromotionSocialLinks />
        </aside>
      ) : (
        <section className="md-cinema-promo" aria-label="Munchbox cinema draw">
          <div className="md-cinema-promo__inner">
            <CinemaArtwork />
            <div className="md-cinema-promo__copy">
              <p className="md-cinema-promo__dates">{promo.phase === "teaser" ? "ENTRIES OPEN AT MIDNIGHT · 3 DECEMBER" : "3–6 DECEMBER 2026 · LUTON"}</p>
              <h2>{entryHeadline}</h2>
              <p className="md-cinema-promo__prize">
                <strong>Avengers: Doomsday</strong> · Cineworld Luton · Wednesday 16 December 2026, 7:20pm
              </p>
              <p>
                Sign in and order from 3–6 December for a chance to win two tickets. Each
                qualifying paid order gets one entry. Add anything else you like.
              </p>
              <p>{orderChannelNotice}</p>
              <div className="md-cinema-promo__actions">
                <Link
                  to="/menus"
                  search={{ brand: "loadd", section: "munch-boxes" }}
                  className="md-cinema-promo__primary"
                >
                  Order a Munchbox →
                </Link>
                <Link to="/account" className="md-cinema-promo__secondary">
                  Register or sign in
                </Link>
              </div>
              <PromotionSocialLinks />
              <details className="md-cinema-promo__terms">
                <summary>Draw details and how to claim</summary>
                <p>
                  Enter from midnight on 3 December until the end of 6 December, UK time. More
                  qualifying orders mean more entries. Your order receipt shows your raffle
                  reference.
                </p>
                <p>
                  Watch the live draw on Monday 7 December at 7pm on {draw}. We’ll publish the
                  winning reference here. The winner has 48 hours after the draw to{" "}
                  <a href="mailto:info@mealdeck.co.uk">contact MealDeck</a> for the tickets.
                </p>
                <p>
                  313 Brands Ltd trading as MealDeck, 314–318 Selbourne Road, Luton LU4 8NU. We use
                  registered contact details to administer the draw.{" "}
                  <Link to="/privacy">Privacy notice</Link>.
                </p>
              </details>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
