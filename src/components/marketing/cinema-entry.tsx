import { useEffect, useState } from "react";
import { initializeMealDeckCustomerClient } from "@/lib/mealdeck-customer-browser";

const confirmation = "This order is entered into the draw for Avengers: Doomsday tickets.";

export function CinemaEntry({ orderId, historyLine = false }: { orderId: string; historyLine?: boolean }) {
  const [entry, setEntry] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const read = async () => {
      try {
        const client = await initializeMealDeckCustomerClient();
        const { data } = await client.rpc("mealdeck_my_cinema_entry", { p_order: orderId });
        if (current) setEntry(typeof data === "string" ? data : null);
      } catch {
        if (current) setEntry(null);
      }
    };
    void read();
    const timer = window.setInterval(read, 60000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [orderId]);
  if (!entry) return null;
  if (historyLine) return (
    <span>{confirmation} Raffle reference <strong>{entry}</strong>.</span>
  );
  return (
    <aside className="rounded-xl border border-amber-500 p-4">
      <strong>{confirmation}</strong>
      <p>
        Your unique raffle reference is <b>{entry}</b> (order number and handover code). Keep it for
        the live draw on 7 December at 7pm on TikTok @mealdeckofficial.
      </p>
    </aside>
  );
}
