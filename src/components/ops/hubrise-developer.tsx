import { useCallback, useEffect, useRef, useState } from "react";
import { initializeMealDeckOpsClient } from "@/lib/mealdeck-ops-browser";
import { actions, label } from "../../../tools/hubrise-kds/actions.mjs";

type Ticket = { id: string; channel: string; status: string; items: string[]; totals: string[]; created: string };
type Result = { configured?: boolean; connected?: boolean; url?: string; orders?: Ticket[] };
type Event = { time: string; event: string; id?: string; status?: string };

export function HubriseDeveloper({ tenantId, locationId }: { tenantId: string; locationId: string }) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [mode, setMode] = useState("checking");
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const events = useRef<Event[]>([]);
  const record = (event: string, fields = {}) => {
    events.current.push({ time: new Date().toISOString(), event, ...fields });
    if (events.current.length > 1000) events.current.shift();
  };
  const run = useCallback(async (action: string, fields: Record<string,string> = {}) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const db = await initializeMealDeckOpsClient();
      const session = (await db.auth.getSession()).data.session;
      if (!session) throw Error();
      const post = async (command: string, payload = {}): Promise<Result> => {
        const res = await fetch("/api/ops/hubrise", {
          method: "POST", cache: "no-store", credentials: "same-origin",
          headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
          body: JSON.stringify({ tenantId, locationId, action: command, ...payload }),
          signal: AbortSignal.timeout(25000),
        });
        if (!res.ok) throw Error();
        return res.json();
      };
      let result = await post(action, fields);
      setMessage("");
      setUrl("");
      if (result.configured === false) {
        setMode("missing");
        setTickets([]);
        return;
      }
      if (result.url) {
        setMode("code");
        setUrl(result.url);
        return;
      }
      if (result.connected && action !== "tickets") {
        if (action === "update") record("confirmed", { id: fields["id"], status: fields["to"] });
        else record("connected");
        result = await post("tickets");
      }
      setMode(result.connected ? "connected" : "offline");
      setTickets(result.orders ?? []);
      for (const {id,status} of result.orders ?? []) {
        if (!events.current.some(e => e.event === "received" && e.id === id && e.status === status))
          record("received", {id,status});
      }
    } catch {
      record(action + " failed");
      setTickets([]);
      setMode("error");
      setUrl("");
      setMessage(action === "update" ? "Status uncertain. Refresh before trying again." :
        "Check your staff login and HubRise connection, then refresh or reconnect.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [tenantId, locationId]);

  useEffect(() => { void run("tickets"); }, [run]);
  useEffect(() => {
    if (mode !== "connected") return;
    const timer = window.setInterval(() => { if (!document.hidden) void run("tickets"); }, 20000);
    return () => window.clearInterval(timer);
  }, [mode, run]);

  function download() {
    const data = JSON.stringify({ location: "1jrrr-0", mode: "developer", events: events.current }, null, 2);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([data], {type: "application/json"}));
    link.download = "mealdeck-luton-developer.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  const button = "md-ops-button md-ops-secondary";
  return <section className="md-ops-card space-y-4 p-4" aria-busy={busy}>
    <h2 className="font-bold">Luton · HubRise developer orders only</h2>
    <p>Test queue for 1jrrr-0 · No payment, refund, dispatch or customer messages.</p>
    <p role="status">{message || ({
      checking: "Checking access…", missing: "HubRise developer credentials are missing on this server.",
      offline: "Disconnected. Connect to check the developer credentials.",
      connected: "Connected · Developer Tools orders from the past 24 hours · Refreshes every 20 seconds",
      code: "Choose Meal Deck → LUTON (1jrrr-0) in HubRise. Enter the one-time code here within 10 minutes.",
    } as Record<string,string>)[mode]}</p>
    <div className="flex flex-wrap gap-2">
      {(mode === "offline" || mode === "error") && <button type="button" className={button} disabled={busy}
        onClick={() => void run("authorize")}>Connect HubRise</button>}
      {mode !== "code" && <button type="button" className={button} disabled={busy}
        onClick={() => void run("tickets")}>Refresh</button>}
      {["connected","code","error"].includes(mode) && <button type="button" className={button} disabled={busy}
        onClick={() => void run("disconnect")}>End local session</button>}
      <button type="button" className={button} onClick={download}>Download sanitised session log</button>
    </div>
    {url && <form className="flex flex-wrap items-center gap-3" onSubmit={e => {
      e.preventDefault();
      const code = String(new FormData(e.currentTarget).get("code") ?? "");
      e.currentTarget.reset();
      void run("connect", {code});
    }}>
      <a href={url} target="_blank" rel="noreferrer" className="underline">Open HubRise</a>
      <input aria-label="One-time HubRise code" className="rounded border p-2" type="password" name="code"
        required maxLength={512} autoComplete="off" placeholder="One-time code" />
      <button className={button} disabled={busy}>Verify connection</button>
    </form>}
    {mode === "connected" && !tickets.length && <p>No developer tickets in the past 24 hours.</p>}
    <div className="grid gap-3 md:grid-cols-2">
      {tickets.map(ticket => <article key={ticket.id} className="space-y-3 rounded-xl border p-4">
        <h3 className="font-bold">TEST · {ticket.channel} · #{ticket.id}</h3>
        <p>{label[ticket.status] ?? ticket.status} · {new Date(ticket.created).toLocaleString("en-GB")}</p>
        <ul>{ticket.items.map((line,i) => <li key={i}>{line}</li>)}</ul>
        {ticket.totals.map(line => <div key={line}>{line}</div>)}
        <div className="flex flex-wrap gap-2">
          {(actions[ticket.status] ?? []).map(to => <button key={to} className={button} type="button"
            disabled={busy} onClick={() => {
              if (["cancelled","rejected","delivery_failed"].includes(to) &&
                !window.confirm("Mark test #" + ticket.id + " as " + label[to] + "?")) return;
              void run("update", {id:ticket.id,from:ticket.status,to});
            }}>{label[to]}</button>)}
          <button type="button" className={button} onClick={() => {
            const preview = window.open("", "_blank");
            if (!preview) { setMessage("Allow the print preview window and retry."); return; }
            preview.opener = null;
            preview.document.title = "TEST ONLY";
            const receipt = preview.document.createElement("pre");
            receipt.style.whiteSpace = "pre-wrap";
            receipt.textContent = ["TEST ONLY · DO NOT PREPARE", "LUTON #" + ticket.id,
              ...ticket.items, ...ticket.totals, "TEST ONLY · NO DISPATCH"].join("\n");
            preview.document.body.append(receipt);
            record("print dialog opened", {id:ticket.id});
            preview.print();
          }}>Print test receipt</button>
        </div>
      </article>)}
    </div>
  </section>;
}
