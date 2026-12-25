import { kioskQrOptions } from "@/lib/kiosk-qr";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  LaunchItemCustomiser,
  type LaunchItemDraft,
} from "@/components/menus/launch-item-customiser";
import { usePublicMenu } from "@/components/menus/use-public-menu";
import {
  addLaunchPick,
  updateLaunchPick,
  launchPickCount,
  encodeLaunchPicks,
  findLaunchMenuItem,
  launchSelectionLabels,
  setLaunchPickQuantity,
  type LaunchMenuPick,
} from "@/lib/launch-menu-picks";
import { launchCrossSelectionSummaries } from "@/lib/launch-menu-upsells";
import {
  formatLaunchMenuItemPrice,
  formatLaunchMenuPrice as money,
  launchMenuOfferBasketDisplayPrice,
} from "@/lib/launch-menu-display-prices";
import { approvedBrandLogos, type ApprovedBrandId } from "@/lib/brand-logos";
import { suggestions, type Insights } from "@/lib/smart-basket";
import { scheduled } from "@/lib/trading-clock";
import { idleState, pickupOpen, readPairingInvitation, type Destination } from "@/lib/kiosk-code";
import { counterRequest, claimBasket } from "@/lib/counter-link";
import { rebuildKioskBasket } from "@/lib/kiosk-basket";
import {
  prepareLaunchCheckout,
  CHECKOUT_GROUP_HANDOFF_KEY,
  CHECKOUT_BASKET_HANDOFF_KEY,
} from "@/lib/launch-basket-transfer";
import { emptyTimedLaunchBasket, updateTimedLaunchBasket } from "@/lib/launch-basket-expiration";
import { encodeOrderContext, ORDER_CONTEXT_KEY } from "@/lib/mealdeck-order-session";
import "@/styles.launch-prices.css";
import "@/styles.kiosk.css";

export const Route = createFileRoute("/kiosk")({
  head: () => ({
    meta: [{ title: "MealDeck · Luton counter" }, { name: "robots", content: "noindex,nofollow" }],
  }),
  component: Counter,
});

async function service() {
  const response = await fetch("/api/checkout", {
    cache: "no-store",
    credentials: "omit",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return false;
  const status = await response.json();
  const time = Date.parse(status?.openingOffer?.serverNow);
  return pickupOpen(status) && Number.isFinite(time) && scheduled("collection", time);
}

function Counter() {
  const [phone, setPhone] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [paired, pair] = useState<boolean | null>(null);
  const active = !!phone || paired === true;
  const menu = usePublicMenu(undefined, active);
  const gate = useQuery({
    queryKey: ["luton-kiosk-service"],
    queryFn: service,
    enabled: active,
    retry: false,
    refetchInterval: 15000,
    networkMode: "always",
  });
  const [started, start] = useState(false);
  const [group, setGroup] = useState("");
  useEffect(() => {
    if (started || phone !== "" || gate.data !== true) setGroup("");
  }, [phone, gate.data, started]);

  const [clock, tick] = useState(0);
  useEffect(() => {
    const fragment = location.hash.slice(1);
    setPhone((previous) => previous ?? fragment);
    if (location.hash) history.replaceState(history.state, "", location.pathname);
    const refresh = () => tick(Date.now());
    refresh();
    const interval = setInterval(refresh, 1000);
    window.addEventListener("pageshow", refresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener("pageshow", refresh);
    };
  }, []);
  const ready =
    menu.ready &&
    gate.data === true &&
    !gate.isError &&
    clock - gate.dataUpdatedAt < 30000 &&
    scheduled("collection", clock);
  const checking = phone === null || menu.loading || gate.isPending || !clock;
  useEffect(() => {
    if (!ready) start(false);
  }, [ready]);
  const [pairCode, setCode] = useState("");
  const [problem, report] = useState("");
  const unpaired = paired === false;
  useEffect(() => {
    if (phone !== "" || unpaired) return;
    let alive = true;
    const ping = async () => {
      try {
        const r = await counterRequest({
          action: "heartbeat",
          status: ready ? "online" : "closed",
        });
        if (alive) pair(r.ok === true);
      } catch {
        if (alive) {
          pair(false);
          start(false);
        }
      }
    };
    void ping();
    const timer = setInterval(ping, 25000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [phone, unpaired, ready]);
  if (phone === "" && !paired)
    return (
      <main className="mdk">
        <div className="mdk-cover">
          <small>MEALDECK · LUTON</small>
          <h2>{paired === null ? "Checking kiosk…" : "Pair this kiosk"}</h2>
          {paired === false && (
            <>
              <p id="pairing-help">
                Ask a manager to create a one-use code in Operations under Kiosks.
                <br />
                It lasts five minutes. Never enter an email sign-in code here.
              </p>
              <input
                style={{ background: "white", color: "#321", padding: 14, borderRadius: 10 }}
                type="password"
                autoComplete="off"
                aria-label="Pairing code"
                aria-describedby="pairing-help"
                autoCapitalize="none"
                spellCheck={false}
                disabled={pairing}
                value={pairCode}
                onChange={(e) => {
                  setCode(e.target.value);
                  report("");
                }}
              />
              <button
                type="button"
                disabled={pairing || !pairCode.trim()}
                onClick={async () => {
                  const token = readPairingInvitation(pairCode);
                  setCode("");
                  if (!token) {
                    report("Use the full kiosk code from Operations. Email codes cannot pair a device.");
                    return;
                  }
                  setPairing(true);
                  report("");
                  try {
                    const r = await counterRequest({ action: "pair", token });
                    if (r.ok !== true) throw new Error("Pairing unavailable");
                    pair(true);
                  } catch {
                    report("Pairing unavailable. Check the device and code with a manager.");
                  } finally {
                    setPairing(false);
                  }
                }}
              >
                {pairing ? "Pairing…" : "Pair device"}
              </button>
              <p role="alert">{problem}</p>
            </>
          )}
        </div>
      </main>
    );
  return (
    <main className="mdk">
      {ready && phone !== null && (phone || started) ? (
        <Session catalogue={menu.catalogue} phone={phone} reset={() => start(false)} />
      ) : (
        <div className="mdk-cover">
          <small>MEALDECK · LUTON</small>
          <h1>
            One order.
            <br />
            <em>Every craving.</em>
          </h1>
          <p>
            {checking
              ? "Checking the kitchen…"
              : ready
                ? "Mix your favourites across our menus. Collect at the counter."
                : "Counter ordering is unavailable. Please ask the team."}
          </p>
          {ready && !checking && <button onClick={() => start(true)}>Touch to order →</button>}
          {ready && !checking && phone === "" && (
            <details
              onToggle={async (e) => {
                const details = e.currentTarget;
                if (!details.open) {
                  setGroup("");
                  return;
                }
                try {
                  const image = await (
                    await import("qrcode")
                  ).toDataURL(location.origin + "/group-order", kioskQrOptions);
                  if (details.open) setGroup(image);
                } catch {
                  setGroup("");
                }
              }}
            >
              <summary className="cursor-pointer p-3 font-bold">
                Ordering together? Split the bill
              </summary>
              <p>
                Scan once on the organiser’s phone to start a private group. Invite your friends
                there and choose separate payments if available. Collect at the counter.
              </p>
              {group && (
                <img
                  width="216"
                  height="216"
                  className="mx-auto"
                  src={group}
                  alt="Open group ordering on your phone"
                />
              )}
              <p>mealdeck.co.uk/group-order</p>
            </details>
          )}
          {!ready && !checking && (
            <button
              onClick={() => {
                void gate.refetch();
                menu.retry();
              }}
            >
              Check again
            </button>
          )}
        </div>
      )}
    </main>
  );
}

type Menu = ReturnType<typeof usePublicMenu>["catalogue"];
function Session({
  catalogue,
  phone,
  reset,
}: {
  catalogue: Menu;
  phone: string;
  reset: () => void;
}) {
  const navigate = useNavigate();
  const [local, update] = useState<LaunchMenuPick[]>([]);
  const [claimed, claim] = useState<Awaited<ReturnType<typeof claimBasket>> | null>(null);
  const [draftId] = useState(() => crypto.randomUUID());
  const picks = phone ? (rebuildKioskBasket(claimed?.basket ?? null, catalogue) ?? []) : local;
  const [brandId, choose] = useState("");
  const [filter, setFilter] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [category, setCategory] = useState("");
  const [draft, edit] = useState<LaunchItemDraft | null>(null);
  const [error, warn] = useState("");
  const [review, setReview] = useState(false);
  const [insights, learn] = useState<Insights | null>(null);
  useEffect(() => {
    if (phone || !review) return;
    const controller = new AbortController();
    learn(null);
    void fetch("/api/checkout?basket=1", {
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!controller.signal.aborted && data?.insights?.rules?.enabled) learn(data.insights);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [phone, review]);
  const [qr, setQr] = useState("");
  const [busy, wait] = useState(false);
  const [intent, setIntent] = useState<Destination | null>(null);

  const activity = useRef(Date.now());
  const [, refresh] = useState(0);
  const brand = catalogue.find((b) => b.id === brandId) ?? catalogue[0];
  const term = filter.trim().toLowerCase();
  const menuGroups = (term ? catalogue : brand ? [brand] : []).flatMap((source) =>
    source.sections.flatMap((section) => {
      const items = section.items.filter((item) =>
        (showAll || (item.available === true && (item.pricePence !== null || item.priceVariants?.length))) &&
        (!term || [source.name, section.title, item.name, item.description].join(" ").toLowerCase().includes(term)),
      );
      return items.length ? [{ source, section, items }] : [];
    }),
  );
  const activeCategory = !term && menuGroups.some(({ section }) => section.id === category) ? category : "";
  const groups = menuGroups.filter(({ section }) => !activeCategory || section.id === activeCategory);
  const matches = groups.reduce((total, group) => total + group.items.length, 0);
  function resetFilters() {
    setFilter("");
    setCategory("");
  }
  const price = launchMenuOfferBasketDisplayPrice(picks, catalogue);
  const raw = encodeLaunchPicks(picks);
  const valid = !!rebuildKioskBasket(raw, catalogue);
  // A touch may be newer than the parent's last one-second refresh.
  const { remaining, warning, expired } = idleState(activity.current, Date.now());
  const [confirmReset, setConfirm] = useState(false);
  const idle = !phone && warning;
  useEffect(() => {
    if (phone) return;
    function touch() {
      if (!idleState(activity.current, Date.now()).warning && !intent)
        activity.current = Date.now();
    }
    window.addEventListener("pointerdown", touch);
    window.addEventListener("keydown", touch);
    window.addEventListener("scroll", touch, true);
    return () => {
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
      window.removeEventListener("scroll", touch, true);
    };
  }, [phone, intent]);
  useEffect(() => {
    if (!phone && expired) reset();
  }, [expired, phone, reset]);

  async function handoff(destination: Destination) {
    wait(true);
    warn("");
    try {
      if (!valid || !(await service()))
        throw new Error("Collection is unavailable. Please ask the team.");
      const { token: code } = await counterRequest({
        action: "issue",
        draftId,
        destination,
        basket: raw,
      });
      if (!code) throw new Error();
      const value = destination === "phone" ? location.origin + "/kiosk#" + code : code;
      const image = await (await import("qrcode")).toDataURL(value, kioskQrOptions);
      if (idleState(activity.current, Date.now()).warning) return;
      setQr(image);
      setIntent(destination);
      activity.current = Date.now();
    } catch {
      warn("Cannot create this code. Check availability or ask the team to take your order.");
    } finally {
      wait(false);
    }
  }

  async function checkout() {
    wait(true);
    warn("");
    try {
      if (!(await service()) || !claimed || !rebuildKioskBasket(claimed.basket, catalogue))
        throw new Error();
      if (
        sessionStorage.getItem(CHECKOUT_GROUP_HANDOFF_KEY) ||
        sessionStorage.getItem(CHECKOUT_BASKET_HANDOFF_KEY)
      ) {
        warn("You already have a checkout in this tab. Finish it first or scan in a fresh tab.");
        return;
      }
      sessionStorage.setItem(ORDER_CONTEXT_KEY, encodeOrderContext("pickup", true));
      prepareLaunchCheckout(
        picks,
        updateTimedLaunchBasket(emptyTimedLaunchBasket(), picks),
        claimed.claimKey,
      );
      await navigate({ to: "/checkout" });
    } catch {
      warn("Unable to continue. Stay in this tab and retry the same basket.");
    } finally {
      wait(false);
    }
  }

  if (phone && !claimed)
    return (
      <div className="mdk-cover">
        <small>MEALDECK · LUTON PICKUP</small>
        <h2>Open your basket</h2>
        <p>Use this link once. You can check your choices and prices before you pay.</p>
        <button
          disabled={busy}
          onClick={async () => {
            wait(true);
            try {
              if (
                sessionStorage.getItem(CHECKOUT_GROUP_HANDOFF_KEY) ||
                sessionStorage.getItem(CHECKOUT_BASKET_HANDOFF_KEY)
              ) {
                warn("Finish your existing checkout or open the link in another tab.");
                return;
              }
              const saved = await claimBasket(phone);
              if (!saved) throw new Error();
              claim(saved);
            } catch {
              warn(
                "This link may be used, expired or unavailable. Check any previous payment with staff first.",
              );
            } finally {
              wait(false);
            }
          }}
        >
          Review basket
        </button>
        <p role="status">{error}</p>
      </div>
    );
  if (idle || confirmReset)
    return (
      <div className="mdk-cover">
        <h1>{idle ? "Still there?" : "Start over?"}</h1>
        <p>
          {idle
            ? "Clearing this screen in " + Math.max(0, remaining) + " seconds."
            : "Your selections will be cleared from this screen."}
        </p>
        <button
          onClick={() => {
            if (idleState(activity.current, Date.now()).expired) return reset();
            activity.current = Date.now();
            setConfirm(false);
            refresh((n) => n + 1);
          }}
        >
          Keep going
        </button>
        <button onClick={reset}>Clear &amp; finish</button>
      </div>
    );

  if (intent)
    return (
      <div className="mdk-cover">
        <small>UNPAID · LUTON PICKUP</small>
        <h2>{intent === "phone" ? "Scan with your phone" : "Show this code to the cashier"}</h2>
        {valid ? (
          <img src={qr} alt="Basket transfer QR code" />
        ) : (
          <p>Availability changed. Please ask staff.</p>
        )}
        <p>
          {intent === "phone"
            ? "Check your items and pay on your phone."
            : "Take a photo and show it at the till to pay cash."}{" "}
          One scan within five minutes. No order has been placed.
        </p>
        <button onClick={reset}>Done · clear screen</button>
      </div>
    );

  const reviewing = review || !!phone;
  const extras = (() => {
    try {
      return !phone && review && insights
        ? suggestions(catalogue, picks, 0, insights, [], true)
        : [];
    } catch {
      return [];
    }
  })();
  function open(entry: LaunchItemDraft) {
    warn("");
    edit(entry);
  }
  return (
    <>
      <header>
        <strong>MealDeck / Luton</strong>
        <span className="mdk-step">{reviewing ? "Review basket" : "Choose food"}</span>
        {!phone && (
          <button disabled={busy} onClick={() => setConfirm(true)}>
            Start over
          </button>
        )}
      </header>
      <div className="mdk-body">
        {reviewing ? (
          <>
            <h1>Check your basket</h1>
            <p>Counter pickup · No payment taken</p>
            {!valid && (
              <p role="alert">
                {phone
                  ? "Code expired or items unavailable. Please scan a fresh basket."
                  : "Remove any unavailable choices before continuing."}
              </p>
            )}
            {picks.map((p, i) => {
              const entry = findLaunchMenuItem(p.brandId, p.itemId, catalogue);
              return (
                <article key={p.key}>
                  <strong>
                    {p.quantity} × {entry?.item.name ?? "Unavailable"} ·{" "}
                    {money(price.lines[i]?.displayedItemsSubtotalPence ?? null)}
                  </strong>
                  {entry && (
                    <p>
                      {[
                        entry.brand.name,
                        ...launchSelectionLabels(
                          entry.brand,
                          entry.item,
                          p.selections,
                          p.crossSelections ?? [],
                        ),
                        ...launchCrossSelectionSummaries(
                          entry.brand,
                          entry.item,
                          p.selections,
                          p.crossSelections ?? [],
                          catalogue,
                        ).map((x) => x.label),
                      ].join(" · ")}
                    </p>
                  )}
                  {!phone && !busy && (
                    <>
                      {entry && entry.item.available && (
                        <button aria-label={"Edit " + entry.item.name} onClick={() => open({ ...entry, existing: p })}>Edit</button>
                      )}
                      <button
                        aria-label={"Remove " + (entry?.item.name ?? "unavailable item")}
                        onClick={() => {
                          update(setLaunchPickQuantity(picks, p.key, 0));
                          if (picks.length === 1) setReview(false);
                        }}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </article>
              );
            })}
            {!!extras.length && !busy && (
              <>
                <h2>Complete your order</h2>
                <div className="mdk-grid">
                  {extras.map((e) => (
                    <button key={e.item.id} onClick={() => open(e)}>
                      {e.item.name} · {money(e.price)}
                      <small>
                        {e.brand.name} · {e.why}
                      </small>
                    </button>
                  ))}
                </div>
              </>
            )}
            {valid && <h2>Estimated total · {money(price.itemsSubtotalPence)}</h2>}
            <p>
              Final price and stock checked at checkout. For allergies, speak to the team before
              ordering.
            </p>
            <div className="mdk-actions">
              {phone ? (
                <button disabled={!valid || busy} onClick={checkout}>
                  Continue to checkout →
                </button>
              ) : (
                <>
                  <button disabled={busy} onClick={() => { setReview(false); window.scrollTo(0, 0); }}>
                    Back to menu
                  </button>
                  <button disabled={!valid || busy} onClick={() => handoff("cash")}>
                    Cash at counter
                  </button>
                  <button disabled={!valid || busy} onClick={() => handoff("phone")}>
                    Pay on phone →
                  </button>
                </>
              )}
            </div>
            <p role="status">{busy ? "Checking availability…" : error}</p>
          </>
        ) : (
          <>
            <h1>What do you fancy?</h1>
            <p>Mix brands in one basket. Please speak to staff about allergies.</p>
            <nav aria-label="Choose a menu">
              {catalogue.map((b) => (
                <button key={b.id} aria-pressed={!term && brand === b} onClick={() => {
                  resetFilters();
                  choose(b.id);
                }}>
                  <img
                    src={
                      approvedBrandLogos[
                        (b.id === "skorch-burgers" ? "skorch" : b.id) as ApprovedBrandId
                      ]
                    }
                    alt=""
                  />
                  {b.name}
                </button>
              ))}
            </nav>
            <div className="mdk-find">
              <label>Search all menus
                <input type="search" autoComplete="off" maxLength={96} value={filter}
                  placeholder="Dish, flavour or brand"
                  onChange={(event) => { setFilter(event.target.value); setCategory(""); }} />
              </label>
              {!term && <label>Category
                <select value={activeCategory} onChange={(event) => setCategory(event.target.value)}>
                  <option value="">All categories</option>
                  {menuGroups.map(({ section }) => <option key={section.id} value={section.id}>{section.title}</option>)}
                </select>
              </label>}
              {(filter || activeCategory) && <button type="button" onClick={resetFilters}>Clear filters</button>}
            </div>
            <div className="mdk-filter-status">
              <span role="status">{matches ? matches + (matches === 1 ? " dish" : " dishes") +
                (term ? " across all menus" : " on this menu") :
                term ? "No matches. Try a different dish or brand." : "No dishes to show. Try another menu."}</span>
              <label><input type="checkbox" checked={showAll}
                onChange={(event) => { setShowAll(event.target.checked); setCategory(""); }} />
                Show unavailable</label>
            </div>
            {groups.map(({ source, section, items }) => (
              <section key={source.id + "/" + section.id}>
                <h2>{term && source.name + " · "}{section.title}</h2>
                <div className="mdk-grid">
                  {items.map((item) => (
                    <button
                      key={item.id}
                      disabled={
                        item.available !== true ||
                        (item.pricePence === null && !item.priceVariants?.length)
                      }
                      onClick={() => open({ brand: source, section, item })}
                    >
                      <strong>{item.name}</strong>
                      <span>{item.description}</span>
                      <b>
                        {item.available && (item.pricePence !== null || item.priceVariants?.length)
                          ? (item.priceVariants?.length ? "From " : "") +
                            (item.pricePence === null
                              ? "Choose portion"
                              : formatLaunchMenuItemPrice(item)) +
                            "  +"
                          : "Unavailable"}
                      </b>
                    </button>
                  ))}
                </div>
              </section>
            ))}
            {!!picks.length && (
              <footer>
                <button
                  onClick={() => {
                    setReview(true);
                    window.scrollTo(0, 0);
                  }}
                >
                  Review basket ({launchPickCount(picks)}) · {money(price.itemsSubtotalPence)} →
                </button>
              </footer>
            )}
          </>
        )}
      </div>
      <Dialog
        open={!!draft}
        onOpenChange={(v) => {
          if (!v) edit(null);
        }}
      >
        <DialogContent
          className="lm-dialog lm-customise-dialog"
          overlayClassName="lm-dialog-overlay"
          data-menu-brand={draft?.brand.id}
          style={{ "--lm-accent": draft?.brand.accent } as CSSProperties}
        >
          {draft && (
            <LaunchItemCustomiser
              draft={draft}
              basketPicks={picks}
              error={error}
              onBack={() => edit(null)}
              onSave={(choices, qty, cross) => {
                const next = draft.existing
                  ? updateLaunchPick(picks, draft.existing.key, choices, qty, cross, catalogue)
                  : addLaunchPick(
                      picks,
                      draft.brand.id,
                      draft.item.id,
                      choices,
                      qty,
                      cross,
                      catalogue,
                    );
                if (next === picks) {
                  warn("Check stock, choices and quantity.");
                  return;
                }
                update(next);
                edit(null);
                warn("");
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
