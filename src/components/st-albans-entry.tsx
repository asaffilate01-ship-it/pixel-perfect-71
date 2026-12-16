import { useEffect, useRef, useState } from "react";
import { ShoppingBag, ArrowLeft, ArrowDown, Minus, Plus } from "lucide-react";
import { marketingBrands } from "@/lib/marketing-brands";
import { mealDeckArtwork } from "@/lib/brand-logos";
import { stAlbansOrder } from "@/lib/st-albans-entry.functions";
import {
  brands,
  operation,
  receipt,
  type Menu,
  type Receipt,
} from "@/lib/st-albans-contract";
import {
  groupModifierOptions,
  toggleModifierSelection,
  selectionInstruction,
} from "@/lib/st-albans-options";
import {
  pricedLine,
  totals,
  type Line,
  type Dish,
} from "@/lib/st-albans-basket";
import hero from "@/assets/hero-stalbans.jpg";
import "./st-albans-store.css";

const range = brands.map(
  (id) =>
    marketingBrands.find((b) => b.id === id) ?? {
      id,
      name: "Dulcis",
      category: "Cakes & desserts",
      logo: "https://dulciscakes.com/__l5e/assets-v1/e43c96ff-b4ae-4673-b7e4-aab8279ededd/dulcis-logo-transparent.png",
    },
);
const gbp = (value: number) => "£" + (value / 100).toFixed(2);
const storageKey = "mealdeck.st-albans.receipt.v1";
const sample = (): Menu => ({
  minimum: 0,
  delivery: 350,
  free: null,
  items: brands.map((brand, i) => ({
    brand,
    id: "20000000-0000-4000-8000-" + String(i).padStart(12, "0"),
    price: [445, 595, 545, 225, 575, 325, 495, 275, 395, 295, 525, 495, 375][i],
    name: [
      "Masala omelette roll",
      "Chicken curry with rice",
      "Grilled chicken wrap",
      "Fries",
      "Smash burger",
      "Chocolate cake slice",
      "Fried chicken tenders",
      "Flat white",
      "Virgin mojito",
      "Fresh orange juice",
      "Tomato penne",
      "Vegetable noodles",
      "Breakfast muffin",
    ][i],
    description: "",
    allergens: [],
    options: [],
  })),
});
function CardPayment({ order }: { order: Receipt }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    type Widget = {
      mount: (config: Record<string, unknown>) => { unmount: () => void };
    };
    const win = window as Window & { SumUpCard?: Widget };
    let widget: ReturnType<Widget["mount"]> | undefined,
      active = true;
    const mount = () => {
      if (!active) return;
      try {
        widget = win.SumUpCard?.mount({
          id: "sta-card",
          checkoutId: order.checkout_id,
          locale: "en-GB",
          country: "GB",
          currency: "GBP",
          amount: (order.total / 100).toFixed(2),
        });
        if (!widget) setFailed(true);
      } catch {
        setFailed(true);
      }
    };
    const script = document.createElement("script");
    if (win.SumUpCard) mount();
    else {
      script.src = "https://gateway.sumup.com/gateway/ecom/card/v2/sdk.js";
      script.onload = mount;
      script.onerror = () => setFailed(true);
      document.head.appendChild(script);
    }
    return () => {
      active = false;
      script.remove();
      widget?.unmount();
    };
  }, [order]);
  return (
    <>
      {failed && (
        <p role="alert">
          Payment form unavailable. Refresh this order before trying again.
        </p>
      )}
      <div id="sta-card" />
    </>
  );
}
export function StAlbansStore() {
  const [catalog, setCatalog] = useState<Menu | null>(null),
    [demo, setDemo] = useState(false),
    [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState(""),
    [basket, setBasket] = useState<Line[]>([]),
    [review, setReview] = useState(false);
  const [delivery, setDelivery] = useState(false),
    [busy, setBusy] = useState(false),
    [message, say] = useState("");
  const [order, setOrder] = useState<Receipt | null>(null),
    [confirmed, confirm] = useState(false),
    [testDone, finish] = useState(false);
  const attempt = useRef(""),
    lastDraft = useRef(""),
    heading = useRef<HTMLHeadingElement>(null);
  const [extras, choose] = useState<Record<string, string[]>>({});
  useEffect(() => {
    let active = true;
    const { hostname, search } = window.location;
    const preview =
      (hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        hostname.endsWith(".lovableproject.com") ||
        /^(id-)?preview--.+\.lovable\.app$/.test(hostname)) &&
      new URLSearchParams(search).get("preview") === "1";
    if (preview) {
      setCatalog(sample());
      setDemo(true);
      setLoading(false);
      return;
    }
    try {
      const saved = receipt.safeParse(
        JSON.parse(sessionStorage.getItem(storageKey) ?? "null"),
      );
      if (saved.success) {
        setOrder(saved.data);
        setLoading(false);
        return;
      }
    } catch {
      /* session storage unavailable */
    }
    stAlbansOrder({ data: { action: "menu" } })
      .then((r) => {
        if (active && r?.kind === "menu") setCatalog(r.value);
      })
      .catch(() => {
        if (active) say("The kitchen is unavailable. Please try again later.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  function changeView(next: boolean) {
    setReview(next);
    say("");
    requestAnimationFrame(() => heading.current?.focus());
  }
  function add(dish: Dish) {
    const choices = extras[dish.id] ?? [];
    try {
      pricedLine(dish, choices);
    } catch (e) {
      say(e instanceof Error ? e.message : "Check your choices");
      return;
    }
    const key = dish.id + ":" + [...choices].sort().join(",");
    if (
      basket.some((l) => l.key === key && l.qty >= 20) ||
      basket.length >= 50
    ) {
      say("Please check the quantities in your basket.");
      return;
    }
    setBasket((old) =>
      old.some((l) => l.key === key)
        ? old.map((l) => (l.key === key ? { ...l, qty: l.qty + 1 } : l))
        : [...old, { key, dish, choices, qty: 1 }],
    );
    say(dish.name + " added");
  }
  const { subtotal, fee, total } = catalog
    ? totals(basket, catalog, delivery)
    : { subtotal: 0, fee: 0, total: 0 };
  const count = basket.reduce((n, l) => n + l.qty, 0);
  function adjust(key: string, n: number) {
    setBasket((old) =>
      old
        .map((l) =>
          l.key === key ? { ...l, qty: Math.min(20, l.qty + n) } : l,
        )
        .filter((l) => l.qty > 0),
    );
    say("");
  }
  async function submit(form: HTMLFormElement) {
    if (!catalog || busy || !basket.length || subtotal < catalog.minimum)
      return;
    if (demo) {
      finish(true);
      say("");
      return;
    }
    const fields = new FormData(form),
      field = (k: string) => String(fields.get(k) ?? "").trim();
    const draft = {
      action: "pay",
      type: delivery ? "delivery" : "collection",
      expected: total,
      customer_name: field("name"),
      customer_phone: field("phone"),
      customer_email: field("email"),
      address_line1: field("street"),
      city: field("city"),
      postcode: field("postcode"),
      items: basket.map((l) => ({
        menu_item_id: l.dish.id,
        qty: l.qty,
        modifier_ids: l.choices,
      })),
    };
    if (lastDraft.current !== JSON.stringify(draft)) {
      lastDraft.current = JSON.stringify(draft);
      attempt.current = crypto.randomUUID();
    }
    const input = operation.safeParse({ ...draft, attempt: attempt.current });
    if (!input.success) {
      say("Please check your contact details and address.");
      return;
    }
    setBusy(true);
    say("");
    try {
      const r = await stAlbansOrder({ data: input.data });
      if (r?.kind !== "pay") throw Error();
      setOrder(r.value);
      changeView(true);
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(r.value));
      } catch {
        /* Payment still available in this tab. */
      }
    } catch {
      say(
        "We could not confirm this order. Check availability, prices and your postcode before retrying.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function verify() {
    if (!order || busy) return;
    setBusy(true);
    say("");
    try {
      const r = await stAlbansOrder({
        data: {
          action: "status",
          order_id: order.order_id,
          tracking_token: order.tracking_token,
        },
      });
      if (r?.kind !== "status") throw Error();
      if (r.value.paid && !["cancelled", "refunded"].includes(r.value.status)) {
        confirm(true);
        sessionStorage.removeItem(storageKey);
      } else
        say(
          "Payment has not been confirmed. Check your receipt before paying again.",
        );
    } catch {
      say("Unable to check the payment yet. Please keep this page open.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="sta">
      <header>
        <a href="/" aria-label="MealDeck home">
          <img src={mealDeckArtwork.src} alt="MealDeck" />
        </a>
        <strong>St Albans</strong>
        {catalog && !order && !testDone && (
          <button disabled={busy} onClick={() => changeView(!review)}>
            {review ? (
              <>
                <ArrowLeft /> Menu
              </>
            ) : (
              <>
                <ShoppingBag /> {count} · {gbp(subtotal)}
              </>
            )}
          </button>
        )}
      </header>
      {demo && (
        <aside>Preview only · Sample menu and prices · No live orders</aside>
      )}
      {!review && !order && (
        <section className="sta-hero">
          <img src={hero} alt="" />
          <div>
            <small>MEALDECK / ST ALBANS</small>
            <h1>
              Pick your favourites.
              <br />
              Mix your order.
            </h1>
            <p>
              Monday to Friday · 9am–4pm
              <br />
              Closed on bank holidays
            </p>
            <a href="#sta-menu">
              {catalog ? "Order for pickup or delivery" : "Explore the brands"}{" "}
              <ArrowDown />
            </a>
          </div>
        </section>
      )}
      <section id="sta-menu" className="sta-panel">
        <h2 tabIndex={-1} ref={heading}>
          {order
            ? "Order #" + order.number
            : review
              ? "Your St Albans basket"
              : "The St Albans line-up"}
        </h2>
        <p role="status">{message}</p>
        {order ? (
          <>
            {confirmed ? (
              <>
                <h3>Payment confirmed</h3>
                <p>Keep your order number for collection or delivery.</p>
                <a href="/st-albans">New order</a>
              </>
            ) : (
              <>
                <h3>Pay {gbp(order.total)}</h3>
                <CardPayment order={order} />
                <button disabled={busy} onClick={verify}>
                  Check payment status
                </button>
                <p>
                  After payment, check your status here. If you have already
                  paid, do not pay again.
                </p>
                <button
                  className="quiet"
                  onClick={() => {
                    if (
                      window.confirm(
                        "Leave this payment? This does not cancel a payment already made.",
                      )
                    ) {
                      sessionStorage.removeItem(storageKey);
                      window.location.reload();
                    }
                  }}
                >
                  Leave checkout
                </button>
              </>
            )}
          </>
        ) : testDone ? (
          <>
            <p>
              Sample checkout complete · {gbp(total)} · No payment or order
              sent.
            </p>
            <button
              onClick={() => {
                finish(false);
                setBasket([]);
                changeView(false);
              }}
            >
              Start again
            </button>
          </>
        ) : review && catalog ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(e.currentTarget);
            }}
          >
            <fieldset disabled={busy}>
              {!count && (
                <>
                  <p>Your basket is empty.</p>
                  <button type="button" onClick={() => changeView(false)}>
                    Browse menus
                  </button>
                </>
              )}
              {basket.map((l) => (
                <div key={l.key} className="sta-line">
                  <div>
                    <strong>{l.dish.name}</strong>
                    <p>
                      {l.dish.options
                        .filter((m) => l.choices.includes(m.id))
                        .map((m) => m.name)
                        .join(", ")}
                    </p>
                    {gbp(pricedLine(l.dish, l.choices) * l.qty)}
                  </div>
                  <span>
                    <button
                      type="button"
                      aria-label={"Remove " + l.dish.name}
                      onClick={() => adjust(l.key, -1)}
                    >
                      <Minus />
                    </button>
                    {l.qty}
                    <button
                      type="button"
                      disabled={l.qty >= 20}
                      aria-label={"More " + l.dish.name}
                      onClick={() => adjust(l.key, 1)}
                    >
                      <Plus />
                    </button>
                  </span>
                </div>
              ))}
              {!!count && (
                <>
                  <div className="sta-choices">
                    {["Pickup", "Delivery"].map((v, i) => (
                      <button
                        type="button"
                        aria-pressed={delivery === !!i}
                        key={v}
                        onClick={() => setDelivery(!!i)}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                  {!demo && (
                    <>
                      <label>
                        Full name
                        <input
                          name="name"
                          required
                          autoComplete="name"
                          maxLength={100}
                        />
                      </label>
                      <label>
                        Phone
                        <input
                          name="phone"
                          type="tel"
                          required
                          autoComplete="tel"
                        />
                      </label>
                      <label>
                        Email
                        <input
                          name="email"
                          type="email"
                          required
                          autoComplete="email"
                        />
                      </label>
                      {delivery && (
                        <>
                          <label>
                            Street address
                            <input
                              name="street"
                              autoComplete="street-address"
                              required
                            />
                          </label>
                          <label>
                            Town
                            <input name="city" required />
                          </label>
                          <label>
                            Postcode
                            <input
                              name="postcode"
                              autoComplete="postal-code"
                              required
                            />
                          </label>
                        </>
                      )}
                    </>
                  )}
                  <p>Food and drinks · {gbp(subtotal)}</p>
                  {delivery && <p>Delivery · {gbp(fee)}</p>}
                  {subtotal < catalog.minimum && (
                    <p>Minimum spend {gbp(catalog.minimum)}</p>
                  )}
                  <button disabled={busy || subtotal < catalog.minimum}>
                    {busy
                      ? "Checking…"
                      : demo
                        ? "Test checkout"
                        : "Continue to payment"}{" "}
                    · {gbp(total)}
                  </button>
                </>
              )}
            </fieldset>
          </form>
        ) : (
          <>
            {!catalog && (
              <p>
                {loading
                  ? "Checking availability…"
                  : "Ordering is closed. Planned opening Monday 4 January 2027. Browse our brands below."}
              </p>
            )}
            {catalog && (
              <button className="quiet" onClick={() => setFilter("")}>
                All brands
              </button>
            )}
            <div className="sta-tiles">
              {range
                .filter(
                  (b) =>
                    !catalog || catalog.items.some((i) => i.brand === b.id),
                )
                .map((b) => {
                  const content = (
                    <>
                      <img
                        loading="lazy"
                        src={b.logo}
                        alt=""
                        onError={(e) => (e.currentTarget.hidden = true)}
                      />
                      <strong>{b.name}</strong>
                      <span>{b.category}</span>
                    </>
                  );
                  return catalog ? (
                    <button
                      key={b.id}
                      aria-pressed={filter === b.id}
                      onClick={() => {
                        setFilter(b.id);
                        document.getElementById("sta-dishes")?.scrollIntoView();
                      }}
                    >
                      {content}
                    </button>
                  ) : (
                    <article key={b.id}>{content}</article>
                  );
                })}
            </div>
            {catalog && (
              <div id="sta-dishes">
                <h2>
                  {range.find((b) => b.id === filter)?.name ?? "All menus"}
                </h2>
                <button
                  className="quiet"
                  onClick={() => {
                    setFilter("");
                    heading.current?.focus();
                  }}
                >
                  Choose another brand
                </button>
                <p>For allergies, check with the kitchen before ordering.</p>
                <div className="sta-dishes">
                  {catalog.items
                    .filter((d) => !filter || d.brand === filter)
                    .map((d) => (
                      <article key={d.id}>
                        <small>
                          {range.find((b) => b.id === d.brand)?.name}
                        </small>
                        <h3>{d.name}</h3>
                        <p>{d.description}</p>
                        {d.allergens.length > 0 && (
                          <p>Contains {d.allergens.join(", ")}</p>
                        )}
                        {groupModifierOptions(d.options).map((g) => (
                          <fieldset key={g.name}>
                            <legend>
                              {g.name} · {selectionInstruction(g)}
                            </legend>
                            {g.modifiers.map((m) => (
                              <label key={m.id}>
                                <input
                                  type="checkbox"
                                  checked={
                                    extras[d.id]?.includes(m.id) ?? false
                                  }
                                  onChange={() => {
                                    const next = toggleModifierSelection(
                                      extras[d.id] ?? [],
                                      g,
                                      m,
                                    );
                                    if (next.error) say(next.error);
                                    else
                                      choose({
                                        ...extras,
                                        [d.id]: [...next.selected],
                                      });
                                  }}
                                />
                                {m.name}{" "}
                                {m.price_cents ? gbp(m.price_cents) : ""}
                              </label>
                            ))}
                          </fieldset>
                        ))}
                        <button onClick={() => add(d)}>
                          Add ·{" "}
                          {gbp(
                            d.price +
                              d.options
                                .filter((o) => extras[d.id]?.includes(o.id))
                                .reduce((n, o) => n + o.price_cents, 0),
                          )}
                        </button>
                      </article>
                    ))}
                </div>
              </div>
            )}
          </>
        )}
      </section>
      <footer>
        MealDeck · St Albans <a href="/privacy">Privacy</a>
      </footer>
    </main>
  );
}
