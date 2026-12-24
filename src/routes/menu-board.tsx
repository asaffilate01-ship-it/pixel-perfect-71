import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { usePublicMenu } from "@/components/menus/use-public-menu";
import { formatLaunchMenuItemPrice } from "@/lib/launch-menu-display-prices";
export const Route = createFileRoute("/menu-board")({
  component: Board,
  head: () => ({ meta: [{ name: "robots", content: "noindex,nofollow" }] }),
});
function Board() {
  const menu = usePublicMenu();
  const [index, move] = useState(0);
  const [auto, play] = useState(false);
  const [clock, tick] = useState(0);
  useEffect(() => {
    const update = () => tick(Date.now());
    update();
    const timer = setInterval(update, 3000);
    window.addEventListener("pageshow", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pageshow", update);
    };
  }, []);
  const pages =
    menu.ready && menu.updatedAt > 0 && clock - menu.updatedAt < 45000
      ? menu.catalogue.flatMap((b) => {
          const items = b.sections.flatMap((s) =>
            s.items.flatMap((i) => {
              if (i.available !== true) return [];
              if (!i.priceVariants?.length) return i.pricePence !== null ? [i] : [];
              const amounts = i.priceVariants.flatMap((v) =>
                v.available !== false && typeof v.pricePence === "number" && v.pricePence >= 0
                  ? [v.pricePence]
                  : [],
              );
              return amounts.length ? [{ ...i, pricePence: Math.min(...amounts) }] : [];
            }),
          );
          return Array.from({ length: Math.ceil(items.length / 6) }, (_, p) => ({
            brand: b.name,
            items: items.slice(p * 6, p * 6 + 6),
          }));
        })
      : [];
  useEffect(() => {
    play(!window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }, []);
  useEffect(() => {
    if (!auto || pages.length < 2) return;
    const timer = setInterval(() => move((n) => (n + 1) % pages.length), 15000);
    return () => clearInterval(timer);
  }, [auto, pages.length]);
  const page = pages[index % pages.length];
  return (
    <main className="md-display">
      <style>{`.md-display{background:radial-gradient(ellipse at top right,#56253f,transparent 56%),#200f21;color:#fff8ea;min-height:100dvh;padding:4vmin 6vw;font-size:clamp(1rem,2.6vmin,2rem)}
 .md-display h1{font-size:clamp(2.1rem,7vmin,7rem);line-height:1.1;margin:2vh 0;color:#ffd874}
 .md-display article{display:flex;justify-content:space-between;gap:1rem;align-items:center;border-bottom:1px solid #ffffff38;padding:1.9vmin 0;font-weight:700}
 .md-display b{color:#ffd874;white-space:nowrap}
 .md-display nav{display:flex;flex-wrap:wrap;align-items:center;gap:.6rem;margin:3vmin 0}
 .md-display button{min-height:46px;padding:.4rem 1rem;border-radius:4rem;border:1px solid #ffdf93;font-size:1rem}`}</style>
      <strong>MEALDECK · LUTON</strong>
      {page ? (
        <>
          <h1>{page.brand}</h1>
          {page.items.map((i) => (
            <article key={i.id}>
              <span>{i.name}</span>
              <b>
                {i.priceVariants?.length ? "From " : ""}
                {formatLaunchMenuItemPrice(i)}
              </b>
            </article>
          ))}
          <nav aria-label="Browse menu">
            <button onClick={() => move((n) => (n + pages.length - 1) % pages.length)}>
              Previous
            </button>
            <span>
              {(index % pages.length) + 1} / {pages.length}
            </span>
            <button onClick={() => move((n) => (n + 1) % pages.length)}>Next</button>
            <button onClick={() => play(!auto)}>{auto ? "Pause" : "Rotate"}</button>
          </nav>
          <p>
            Extras may cost more. Ask our team about allergens and availability before ordering.
          </p>
        </>
      ) : (
        <>
          <h1>{menu.loading ? "Checking the menu…" : "Please ask our team for the menu"}</h1>
          <button onClick={() => menu.retry()}>Refresh</button>
        </>
      )}
    </main>
  );
}
