import { amarMatches } from "@/lib/amar";
import { useEffect, useRef, useState } from "react";
import { cinemaPromoConfigMatches } from "@/lib/mealdeck-cinema-promotion";
import { opsRpc } from "@/lib/mealdeck-ops-browser";

type Entry = {
  reference: string;
  code?: string;
  spend?: number;
  number: string;
  paid: string;
  name: string;
  email: string;
  phone: string;
};
type Draw = {
  serverNow?: string;
  claimBy?: string;
  claimed?: boolean;
  winner: string | null;
  drawReady: boolean;
  entries: Entry[];
};
const ukTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Europe/London",
});

export function PromoPanel(props: { tenant: string; location: string }) {
  const [festive, setFestive] = useState(true);
  return (
    <>
      <nav aria-label="Promotion" className="flex flex-wrap gap-2">
        <button
          type="button"
          className="md-ops-button"
          aria-pressed={festive}
          onClick={() => setFestive(true)}
        >
          Ibraq festive giveaway
        </button>
        <button
          type="button"
          className="md-ops-button"
          aria-pressed={!festive}
          onClick={() => setFestive(false)}
        >
          Cinema archive
        </button>
      </nav>
      <ScopedPromoPanel
        key={JSON.stringify([props.tenant, props.location, festive])}
        festive={festive}
        {...props}
      />
    </>
  );
}

function ScopedPromoPanel({
  tenant,
  location,
  festive,
}: {
  tenant: string;
  location: string;
  festive: boolean;
}) {
  const publicRpc = festive ? "mealdeck_amar_public" : "mealdeck_cinema_public";
  const matchesConfig = festive ? amarMatches : cinemaPromoConfigMatches;
  const [loaded, setLoaded] = useState<{ scope: string; draw: Draw } | null>(null);
  const [message, setMessage] = useState("Loading promotion…");
  const [revision, refresh] = useState(0);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const drawInFlight = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const scope = JSON.stringify([tenant, location, revision]);
  const draw = loaded?.scope === scope ? loaded.draw : null;
  useEffect(() => {
    let current = true;
    setMessage("Loading promotion…");
    opsRpc<unknown>(publicRpc)
      .then((config) =>
        matchesConfig(config)
          ? opsRpc<Draw | null>(
              festive ? "mealdeck_ops_amar_entries" : "mealdeck_ops_cinema_entries",
              { p_tenant: tenant, p_location: location },
            )
          : null,
      )
      .then((data) => {
        if (current) {
          setLoaded(data ? { scope, draw: data } : null);
          setMessage(data ? "" : "The £10 draw is awaiting database activation.");
        }
      })
      .catch(() => {
        if (current) {
          setLoaded(null);
          setMessage("Could not load promotion entries. Check your access and retry.");
        }
      });
    return () => {
      current = false;
    };
  }, [tenant, location, scope, festive, publicRpc, matchesConfig]);
  const canRedraw =
    festive &&
    !!draw?.winner &&
    !draw.claimed &&
    !!draw.claimBy &&
    !!draw.serverNow &&
    Date.parse(draw.serverNow) >= Date.parse(draw.claimBy);
  async function publishWinner(claim = false) {
    if (
      busy ||
      drawInFlight.current ||
      !draw?.drawReady ||
      draw.claimed ||
      (draw.winner && !canRedraw && !claim) ||
      !draw.entries.length ||
      !window.confirm(
        claim
          ? "Confirm that the winning member has claimed the prize?"
          : canRedraw
            ? "Confirm no claim was received and publish a new winning reference?"
            : "Draw one random winning order and publish its raffle reference on MealDeck?",
      )
    )
      return;
    drawInFlight.current = true;
    setBusy(true);
    try {
      const configuration = await opsRpc<unknown>(publicRpc);
      if (!mounted.current) return;
      if (!matchesConfig(configuration)) {
        setLoaded(null);
        setMessage(
          "Draw blocked: the £10 minimum, closing date or draw time is not verified. Check the MealDeck database.",
        );
        return;
      }
      if (festive)
        await opsRpc("mealdeck_ops_draw_amar", {
          p_tenant: tenant,
          p_location: location,
          p_previous: draw.winner,
          p_action: claim ? "claim" : "draw",
        });
      else await opsRpc("mealdeck_ops_draw_cinema", { p_tenant: tenant, p_location: location });
      if (mounted.current) refresh((n) => n + 1);
    } catch {
      if (mounted.current) {
        setLoaded(null);
        setMessage("Could not confirm the draw. Refresh to check the recorded result.");
      }
    } finally {
      drawInFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const term = query.trim().toLowerCase();
  const matches =
    draw?.entries.filter((entry) =>
      [entry.reference, entry.code, entry.number, entry.name, entry.email, entry.phone].some(
        (value) =>
          String(value ?? "")
            .toLowerCase()
            .includes(term),
      ),
    ) ?? [];
  return (
    <section className="md-ops-card p-5">
      {festive ? (
        <>
          <h2 className="text-xl font-black">Meal Deck × Amar Attire · Ibraq festive giveaway</h2>
          <p>
            21 Dec 2026 – 3 Jan 2027 · £10 after discounts excluding delivery · One entry per paid
            member order
          </p>
          <p>
            Draw on 7 January. Announce the reference on social media immediately after drawing.
            Check claims at info@mealdeck.co.uk before redrawing.
          </p>
        </>
      ) : (
        <>
          <h2 className="text-xl font-black">Promos · Avengers cinema draw</h2>
          <img
            src="/promos/december-ticket-draw.webp"
            width={1200}
            height={800}
            className="my-3 block h-auto w-full max-w-lg rounded-xl"
            alt="MealDeck Avengers: Doomsday ticket draw at Cineworld Luton, 16 December 2026 at 7:20pm"
          />
          <p>
            3–11 December 2026 · One entry per registered MealDeck order with a final paid total of
            £10 or more
          </p>
        </>
      )}
      <button className="md-ops-button" disabled={busy} onClick={() => refresh((n) => n + 1)}>
        Refresh entries
      </button>
      <p role="status">{message}</p>
      {draw && (
        <>
          <p>
            {draw.entries.length} entries ·{" "}
            {draw.winner
              ? "Winning reference " + draw.winner
              : festive
                ? "Draw on 7 January 2027"
                : "Draw on 12 December at 7pm"}
          </p>
          {festive && draw.winner && draw.claimBy && (
            <p>
              {draw.claimed
                ? "Prize claimed"
                : "Claim deadline (UK) " + ukTime.format(new Date(draw.claimBy))}
            </p>
          )}
          {festive && draw.winner && !draw.claimed && !canRedraw && (
            <button className="md-ops-button" disabled={busy} onClick={() => publishWinner(true)}>
              Record claim
            </button>
          )}
          {draw.drawReady && (!draw.winner || canRedraw) && (
            <button
              className="md-ops-button md-ops-primary"
              disabled={busy || !draw.entries.length}
              onClick={() => publishWinner()}
            >
              {canRedraw ? "Redraw unclaimed prize" : "Draw and publish winner"}
            </button>
          )}
          <label className="my-4 grid gap-1 text-sm font-semibold">
            Find an entry
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Order, raffle reference, code or customer"
              className="min-h-11 w-full max-w-lg rounded-lg border bg-transparent px-3"
            />
          </label>
          <p role="status" className="mb-3 text-sm">
            {draw.entries.length === 0
              ? "No qualifying paid orders yet."
              : term
                ? matches.length + " matching " + (matches.length === 1 ? "entry" : "entries")
                : ""}
          </p>
          {matches.length > 0 && (
            <table className="block w-full text-left text-sm lg:table">
              <caption className="sr-only">Registered MealDeck draw entries</caption>
              <thead className="sr-only lg:not-sr-only lg:table-header-group">
                <tr>
                  {[
                    "Order",
                    "Raffle reference",
                    festive ? "Eligible spend" : "Handover code",
                    "Paid (UK time)",
                    "Customer",
                  ].map((title) => (
                    <th className="p-2" scope="col" key={title}>
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="grid gap-3 sm:grid-cols-2 lg:table-row-group">
                {matches.map((e) => (
                  <tr
                    key={e.reference}
                    className="block min-w-0 rounded-xl border p-3 lg:table-row lg:border-x-0"
                  >
                    {[
                      ["Order", e.number],
                      ["Raffle reference", e.reference],
                      festive
                        ? ["Eligible spend", "£" + ((e.spend ?? 0) / 100).toFixed(2)]
                        : ["Handover code", e.code],
                      ["Paid (UK time)", ukTime.format(new Date(e.paid))],
                    ].map(([label, value]) => (
                      <td className="block break-words py-1 lg:table-cell lg:p-2" key={label}>
                        <span aria-hidden="true" className="mr-2 font-semibold lg:hidden">
                          {label}
                        </span>
                        {value}
                      </td>
                    ))}
                    <td className="block break-words pt-2 lg:table-cell lg:p-2">
                      <strong className="block">{e.name}</strong>
                      <span className="block [overflow-wrap:anywhere]">{e.email}</span>
                      <span>{e.phone}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
