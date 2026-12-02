import { useEffect, useState } from "react";
import { opsRpc } from "@/lib/mealdeck-ops-browser";

type Entry = {
  reference: string;
  code: string;
  number: string;
  paid: string;
  name: string;
  email: string;
  phone: string;
};
type Draw = { winner: string | null; drawReady: boolean; entries: Entry[] };
const ukTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Europe/London",
});

export function PromoPanel({ tenant, location }: { tenant: string; location: string }) {
  const [draw, setDraw] = useState<Draw | null>(null);
  const [message, setMessage] = useState("Loading promotion…");
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    opsRpc<Draw | null>("mealdeck_ops_cinema_entries", { p_tenant: tenant, p_location: location })
      .then((data) => {
        if (current) {
          setDraw(data);
          setMessage(data ? "" : "The two qualifying products have not been configured.");
        }
      })
      .catch(() => {
        if (current) {
          setDraw(null);
          setMessage("Could not load promotion entries. Check your access and retry.");
        }
      });
    return () => {
      current = false;
    };
  }, [tenant, location, revision]);
  async function publishWinner() {
    if (
      busy ||
      !window.confirm("Draw one random winning order and publish its raffle reference on MealDeck?")
    )
      return;
    setBusy(true);
    try {
      await opsRpc("mealdeck_ops_draw_cinema", { p_tenant: tenant, p_location: location });
      refresh((n) => n + 1);
    } catch {
      setMessage("Could not confirm the draw. Refresh to check the recorded result.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="md-ops-card p-5">
      <h2 className="text-xl font-black">Promos · Munchbox cinema draw</h2>
      <img src="/promos/munchbox-tickets.webp" width={1200} height={800}
        className="my-3 block h-auto w-full max-w-lg rounded-xl"
        alt="MealDeck Avengers: Doomsday ticket draw at Cineworld Luton, 16 December 2026 at 7:20pm" />
      <p>3–6 December 2026 · One entry per qualifying paid order</p>
      <button className="md-ops-button" onClick={() => refresh((n) => n + 1)}>
        Refresh entries
      </button>
      <p role="status">{message}</p>
      {draw && (
        <>
          <p>
            {draw.entries.length} entries ·{" "}
            {draw.winner ? "Winning reference " + draw.winner : "Draw on 7 December at 7pm"}
          </p>
          {draw.drawReady && !draw.winner && (
            <button
              className="md-ops-button md-ops-primary"
              disabled={busy || !draw.entries.length}
              onClick={publishWinner}
            >
              Draw and publish winner
            </button>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Registered Munchbox draw entries</caption>
              <thead>
                <tr>
                  {["Order", "Handover code", "Paid (UK time)", "Customer", "Email", "Phone"].map(
                    (title) => (
                      <th className="p-2" key={title}>
                        {title}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {draw.entries.map((e) => (
                  <tr key={e.reference}>
                    {[
                      e.number,
                      e.code,
                      ukTime.format(new Date(e.paid)),
                      e.name,
                      e.email,
                      e.phone,
                    ].map((value, i) => (
                      <td className="p-2" key={i}>
                        {value}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
