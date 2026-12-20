import { ExternalLink } from "lucide-react";
import {
  createContext,
  useContext,
  useRef,
  useEffect,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import { getAmar } from "@/lib/amar.functions";
import { useCinemaPromotion } from "./use-cinema-promotion";
import "./festive.css";

const Context = createContext<ReturnType<typeof useCinemaPromotion>>(null);
export const useFestive = () => useContext(Context);
export function FestiveProvider({
  children,
  internal,
}: {
  children: ReactNode;
  internal: boolean;
}) {
  return internal ? (
    <>{children}</>
  ) : (
    <CustomerCampaign>{children}</CustomerCampaign>
  );
}
function CustomerCampaign({ children }: { children: ReactNode }) {
  const status = useCinemaPromotion(getAmar);
  return <Context.Provider value={status}>{children}</Context.Provider>;
}
export function Partner({ children }: { children: ReactNode }) {
  return (
    <a
      href="https://amarattire.co.uk/"
      target="_blank"
      rel="noopener noreferrer"
      className="underline"
    >
      {children}{" "}
      <ExternalLink
        size={13}
        className="inline"
        aria-label="opens in a new tab"
      />
    </a>
  );
}
function GiveawayLogo() {
  return (
    <a
      className="aa-brand"
      href="https://amarattire.co.uk/"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Amar Attire × Meal Deck · Visit Amar Attire in a new tab"
    >
      <img
        src="/promos/amar-mealdeck.jpg"
        width="1536"
        height="512"
        alt="Amar Attire × Meal Deck"
      />
    </a>
  );
}
function Prize() {
  return (
    <div className="aa-prize">
      <img
        src="/promos/ibraq.jpg"
        alt="Ibraq fragrances in a diamond presentation case"
        width="1229"
        height="1536"
      />
    </div>
  );
}
function Actions() {
  return (
    <div className="aa-actions">
      <Link to="/menus" search={{}}>
        Order now
      </Link>
      <Link to="/account">Register or sign in</Link>
    </div>
  );
}
function Rules() {
  return (
    <details className="aa-rules">
      <summary>Draw details and how to claim</summary>
      <p>
        Meal Deck × Amar Attire • Monday 21 December 2026 to Sunday 3 January
        2027, 11:59pm UK time.
      </p>
      <p>
        Register, verify your email and sign in at mealdeck.co.uk before paying.
        Spend £10 or more after discounts, excluding delivery. Each qualifying
        paid order earns one entry. More orders mean more chances to win. Group
        orders count once for the registered organiser.
      </p>
      <p>
        Guest checkouts, third-party orders, cancelled and refunded orders are
        excluded. Find your reference in your order history. We use your
        registered details to administer the draw.{" "}
        <Link to="/privacy">Privacy notice</Link>
      </p>
      <p>
        One winner will be selected at random and announced on our social
        channels on Thursday 7 January 2027. Email{" "}
        <a href="mailto:info@mealdeck.co.uk">info@mealdeck.co.uk</a> from your
        registered email with your draw reference within 48 hours of the draw or
        we’ll redraw. No cash alternative.
      </p>
      <p>
        Follow, like and share if you wish. Social activity and marketing
        consent are optional.
      </p>
      {["mealdeckofficial", "amarattire"].map((handle) => (
        <p key={handle}>
          @{handle} · <a href={"https://www.tiktok.com/@" + handle}>TikTok</a> ·{" "}
          <a href={"https://www.instagram.com/" + handle + "/"}>Instagram</a>
        </p>
      ))}
    </details>
  );
}
let seen = false;
function Popup() {
  const ref = useRef<HTMLDialogElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const pause = () => window.clearTimeout(timer.current);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const key = "mealdeck.amar.20261221";
    try {
      seen ||= sessionStorage.getItem(key) === "1";
    } catch {
      /* storage disabled */
    }
    if (seen && !el.open) return;
    if (!el.open) el.showModal();
    seen = true;
    try {
      sessionStorage.setItem(key, "1");
    } catch {
      /* document fallback */
    }
    timer.current = window.setTimeout(() => el.close(), 12000);
    return pause;
  }, []);
  return (
    <dialog
      className="aa-modal"
      ref={ref}
      aria-labelledby="aa-title"
      onPointerDown={pause}
      onKeyDown={pause}
      onWheel={pause}
      onClick={(e) => {
        if ((e.target as Element).closest("a")) ref.current?.close();
      }}
    >
      <div className="aa-top">
        <button
          type="button"
          aria-label="Close festive giveaway"
          autoFocus
          onClick={() => ref.current?.close()}
        >
          ×
        </button>
        <GiveawayLogo />
      </div>
      <Prize />
      <div className="aa-body">
        <b>✦ Festive giveaway ✦</b>
        <h2 id="aa-title">
          Win the Ibraq Mega
          <br />
          Diamond&nbsp;Collection
        </h2>
        <p>21 Dec 2026 – 3 Jan 2027 · Ends 11:59pm UK</p>
        <p>
          <strong>Sign in and spend £10+</strong> after discounts, excluding
          delivery. One entry per paid order. Guest and third-party orders
          excluded.
        </p>
        <Actions />
        <p>Winner announced 7 January · 48 hours to claim</p>
        <Partner>Explore Amar Attire</Partner>
        <Rules />
      </div>
    </dialog>
  );
}
export function FestiveBanner({
  popup = false,
  offers = false,
}: {
  popup?: boolean;
  offers?: boolean;
}) {
  const status = useFestive();
  if (!status?.approved) return null;
  if (status.phase === "ended") {
    if (!offers) return null;
    return (
      <section className="aa-strip">
        <div>
          <strong>Ibraq Mega Diamond Collection · Entries closed</strong>
          <p>
            {status.winner
              ? "Winning reference " + status.winner
              : "Winner announcement · Thursday 7 January 2027"}
          </p>
          {status.winner && (
            <p>
              {status.claimBy
                ? "Claim deadline (UK) " +
                  new Date(status.claimBy).toLocaleString("en-GB", {
                    timeZone: "Europe/London",
                  })
                : "Prize claimed"}
            </p>
          )}
          <Rules />
        </div>
      </section>
    );
  }
  return (
    <>
      <section className="aa-strip" aria-label="Festive giveaway">
        <GiveawayLogo />
        <Prize />
        <div className="aa-text">
          <b>Festive giveaway · 21 Dec – 3 Jan</b>
          <h2>Win the Ibraq Mega Diamond&nbsp;Collection</h2>
          <p>
            Sign in and spend £10+ after discounts, excluding delivery. One
            entry per direct member order. Guest and third-party orders
            excluded.
          </p>
          <p>
            Meal Deck × <Partner>Amar Attire</Partner> · Winner 7 Jan · 48 hours
            to claim
          </p>
          <Rules />
        </div>
        <Actions />
      </section>
      {popup && <Popup />}
    </>
  );
}
