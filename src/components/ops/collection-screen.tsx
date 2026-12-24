import { useEffect, useRef, useState } from "react";
import type { KdsOrder } from "@/lib/mealdeck-kds";
import { publicQueue } from "@/lib/counter-service";
import "./counter-tools.css";

type Props = { orders: KdsOrder[]; fresh: boolean; lastSync: number | null; canPrint: boolean };
export function CollectionScreen({ orders, fresh, lastSync, canPrint }: Props) {
  const display = useRef<Window | null>(null);
  const [error, report] = useState("");
  const [connected, set] = useState(false);
  const [station, pick] = useState("");
  const queue = fresh ? publicQueue(orders, Date.now()) : null;
  const labels = orders.flatMap((o) =>
    o.routing_complete &&
    !o.blocked_reason &&
    o.accepted_at &&
    (!o.prepStartAt || Date.parse(o.prepStartAt) <= Date.now()) &&
    o.order_number &&
    /^\d{4,19}$/.test(o.order_number)
      ? o.tickets
          .filter((t) => t.status !== "ready")
          .map((t) => ({ id: t.ticket_id, number: o.order_number!, ticket: t }))
      : [],
  );
  const stations = new Map(labels.map((l) => [l.ticket.station_id, l.ticket.station_name]));
  function close() {
    display.current?.close();
    display.current = null;
    set(false);
  }
  useEffect(
    () => () => {
      display.current?.close();
    },
    [],
  );
  useEffect(() => {
    if (!connected) return undefined;
    const screen = display.current;
    if (!screen || screen.closed) {
      set(false);
      return undefined;
    }
    try {
      if (screen.location.href !== "about:blank") {
        display.current = null;
        set(false);
        return undefined;
      }
      const doc = screen.document;
      const body = doc.body;
      body.replaceChildren();
      const add = (tag: string, text: string, parent: HTMLElement = body) => {
        const element = doc.createElement(tag);
        element.textContent = text;
        parent.append(element);
        return element;
      };
      add("h1", "MealDeck  /  Collection");
      if (!queue || !lastSync || Date.now() - lastSync >= 45000)
        add("h2", "Please check at the counter");
      else {
        for (const [name, ids] of [
          ["Ready to collect", queue.ready],
          ["Preparing", queue.packing],
        ] as const) {
          add("h2", name);
          const list = add("section", "");
          if (!ids.length) add("span", "—", list);
          for (const id of ids) add("strong", id, list);
        }
      }
      const timer = screen.setTimeout(
        () => {
          body.textContent = "Please check at the counter";
        },
        Math.max(0, (lastSync ?? 0) + 45000 - Date.now()),
      );
      return () => screen.clearTimeout(timer);
    } catch {
      display.current = null;
      set(false);
      return undefined;
    }
  }, [connected, orders, fresh, lastSync]);
  function launch() {
    const w = window.open("", "_blank", "popup,width=1120,height=800");
    if (!w) {
      report("Allow a second window for the collection screen.");
      return;
    }
    w.opener = null;
    w.document.title = "MealDeck · Collection";
    const style = w.document.createElement("style");
    style.textContent =
      "body{background:#23121b;color:white;font:700 4vw system-ui;margin:4vw}h1{font-size:3vw;color:#ffc557}h2{font-size:4vw;margin:2vh 0}section{display:flex;flex-wrap:wrap;gap:1vw;margin-bottom:5vh}strong{background:#ffdb82;color:#281723;padding:1vw 2vw;border-radius:1vw;overflow-wrap:anywhere}section+ h2+section strong{background:#573349;color:white}";
    w.document.head.append(style);
    display.current = w;
    report("");
    set(true);
  }
  return (
    <details className="md-counter">
      <summary>Collection screen &amp; station labels</summary>
      <p>
        Counter pickups only ·{" "}
        {queue
          ? queue.ready.length + " ready · " + queue.packing.length + " preparing"
          : "Waiting for a fresh kitchen update"}
      </p>
      <button type="button" disabled={!connected && !queue} onClick={connected ? close : launch}>
        {connected ? "Close display" : "Open number display ↗"}
      </button>
      <p role="status">{error}</p>
      {canPrint && fresh && (
        <>
          <label>
            Station{" "}
            <select value={station} onChange={(e) => pick(e.target.value)}>
              <option value="">Select a station</option>
              {Array.from(stations, ([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {labels
            .filter((l) => l.ticket.station_id === station)
            .map((l) => (
              <button
                type="button"
                key={l.id}
                onClick={() => {
                  if (!lastSync || Date.now() - lastSync >= 45000) {
                    report("Refresh the kitchen before printing.");
                    return;
                  }
                  const w = window.open("", "_blank", "popup,width=480,height=550");
                  if (!w) {
                    report("Allow a second window to print labels.");
                    return;
                  }
                  w.opener = null;
                  const doc = w.document;
                  doc.title = "MealDeck station label";
                  const sheet = doc.createElement("pre");
                  sheet.style.cssText =
                    "font:bold 14pt monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-width:70mm";
                  sheet.textContent = [
                    "MEALDECK · PACKING LABEL",
                    "#" + l.number,
                    l.ticket.station_name,
                    ...l.ticket.items.map((item) => item.quantity + " × " + item.item_name),
                    "Check full KDS for changes,",
                    "allergies and instructions.",
                    "Not a receipt",
                  ].join("\n");
                  doc.body.append(sheet);
                  w.onafterprint = () => w.close();
                  w.print();
                }}
              >
                Print packing label · #{l.number}
              </button>
            ))}
        </>
      )}
    </details>
  );
}
