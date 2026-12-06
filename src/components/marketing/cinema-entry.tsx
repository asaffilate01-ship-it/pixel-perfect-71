import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { initializeMealDeckCustomerClient } from "@/lib/mealdeck-customer-browser";

const confirmation = "This order is entered into the draw for Avengers: Doomsday tickets.";

export function CinemaEntry({ orderId, historyLine = false }: { orderId: string; historyLine?: boolean }) {
  const [result, setResult] = useState<{ orderId: string; reference: string } | null>(null);
  useEffect(() => {
    let revision = 0;
    let controller: AbortController | undefined;
    const invalidate = () => {
      revision++;
      controller?.abort();
      controller = undefined;
      setResult(null);
    };
    const read = async () => {
      if (document.visibilityState === "hidden" || !navigator.onLine || controller) return;
      const request = revision;
      controller = new AbortController();
      try {
        const client = await initializeMealDeckCustomerClient();
        if (request !== revision) return;
        const { data, error } = await client.rpc("mealdeck_my_cinema_entry", { p_order: orderId })
          .abortSignal(controller.signal);
        if (request === revision) {
          setResult(!error && typeof data === "string" && data ? { orderId, reference: data } : null);
        }
      } catch {
        if (request === revision) setResult(null);
      } finally {
        if (request === revision) controller = undefined;
      }
    };
    const resume = () => {
      if (document.visibilityState === "hidden" || !navigator.onLine) invalidate();
      else void read();
    };
    void read();
    const timer = window.setInterval(read, 60_000);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("offline", invalidate);
    return () => {
      revision++;
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", invalidate);
    };
  }, [orderId]);
  if (result?.orderId !== orderId) return null;
  if (historyLine) return (
    <span>{confirmation} Raffle reference <strong>{result.reference}</strong>.</span>
  );
  return <DrawReceipt key={result.reference} reference={result.reference} />;
}

function DrawReceipt({ reference }: { reference: string }) {
  const [feedback, setFeedback] = useState("");
  async function copyReference() {
    try {
      await navigator.clipboard.writeText(reference);
      setFeedback("Raffle reference copied.");
    } catch {
      setFeedback("Select the reference above to copy it.");
    }
  }
  return (
    <aside className="rounded-xl border border-amber-500 p-4">
      <strong>{confirmation}</strong>
      <p className="mt-2">Your raffle reference <b className="select-all font-mono">{reference}</b></p>
      <p>Watch the live draw on 12 December 2026 at 7pm UK time on TikTok @mealdeckofficial.
        The winner has 48 hours after the draw to claim the tickets.</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4">
        <button type="button" className="min-h-11 rounded-lg border px-3 font-semibold"
          onClick={copyReference}>Copy raffle reference</button>
        <Link to="/offers" className="inline-flex min-h-11 items-center underline">Draw details and results</Link>
      </div>
      <span role="status" className="text-sm">{feedback}</span>
    </aside>
  );
}
