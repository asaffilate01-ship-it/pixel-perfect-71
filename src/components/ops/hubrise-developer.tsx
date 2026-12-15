import { useCallback, useEffect, useRef, useState } from "react";
import { initializeMealDeckOpsClient } from "@/lib/mealdeck-ops-browser";
import { actions, label } from "../../../tools/hubrise-kds/actions.mjs";

import { cleanCode } from "../../../tools/hubrise-kds/code-input.mjs";

type Ticket = { readOnly?: boolean; id: string; channel: string; status: string; items: string[]; totals: string[]; created: string };
type Notification = { event_id:string; order_id:string; cancelled:boolean; received_at:string };
type Result = { callbacks?:Notification[]; callbackUnavailable?:boolean; flytUnavailable?:boolean; ready?: boolean; configured?: boolean; connected?: boolean; url?: string; orders?: Ticket[] };
type Event = { time: string; event: string; eventId?:string; id?: string; status?: string };

const issues: Record<string,string> = {
  session_missing: "MealDeck could not recover this connection session. Check cookies on this site and select Connect test orders again.",
  session_changed: "Another connection was started. Use the newest MealDeck tab.",
  code_format: "Copy just the code inside the approval page’s code box. Check for extra words, links, spaces or line breaks.",
  code_rejected: "The approval service rejected the code (400). It may have expired or already been used.",
  credentials_rejected: "The approval service rejected the credentials (401). Ask an administrator to check the developer settings.",
  state_mismatch: "The approval service returned a different authorisation session. This connection was refused.",
  wrong_location: "The approval service returned a different account or location. Choose Meal Deck LUTON (1jrrr-0).",
  credential_format: "The developer credentials could not be encoded. Ask an administrator to check the server settings.",
  exchange_timeout: "The approval request timed out. Refresh the connection status before trying again.",
  exchange_redirect: "The approval service redirected the request. MealDeck stopped it to protect your credentials.",
  exchange_busy: "The approval service is limiting requests. Wait before starting a new connection.",
  exchange_unreachable: "The MealDeck server could not reach the approval service.",
  exchange_failed: "The approval service returned an unexpected status.",
  invalid_reply: "The approval service did not return a usable token.",
  orders_unavailable: "The saved session could not read orders. Refresh before reconnecting.",
  token_missing: "The connection was approved but the browser did not retain it.",
  staff: "MealDeck could not verify staff access. Sign in again and select Luton.",
};
class ConnectionIssue extends Error {}

export function HubriseDeveloper({ tenantId, locationId }: { tenantId: string; locationId: string }) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [mode, setMode] = useState("checking");
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [notifications,setNotifications] = useState<Notification[]>([]);
  const previous = useRef(new Map<string,string>());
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
      if (!session) throw new ConnectionIssue("staff");
      const post = async (command: string, payload = {}): Promise<Result> => {
        const res = await fetch("/api/ops/hubrise", {
          method: "POST", cache: "no-store", credentials: "same-origin",
          headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
          body: JSON.stringify({ tenantId, locationId, action: command, ...payload }),
          signal: AbortSignal.timeout(25000),
        });
        if (!res.ok) {
          const failure = await res.json().catch(() => null);
          const reason: unknown = failure?.reason;
          if (typeof reason === "string" && Object.hasOwn(issues, reason)) throw new ConnectionIssue(reason);
          if (res.status === 403) throw new ConnectionIssue("staff");
          throw Error();
        }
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
        const state = new URL(result.url).searchParams.get("state");
        if (!state || !(await post("check", {state})).ready) throw new ConnectionIssue("session_missing");
        setMode("code");
        setUrl(result.url);
        return;
      }
      if (result.connected && action !== "tickets") {
        if (action === "update") record("confirmed", { id: fields["id"], status: fields["to"] });
        else record("connected");
        result = await post("tickets");
        if (!result.connected) throw new ConnectionIssue("token_missing");
      }
      setMode(result.connected ? "connected" : "offline");
      setTickets(result.orders ?? []);
      setNotifications(result.callbacks ?? []);
      if (!result.connected) previous.current.clear();
      setMessage([result.callbackUnavailable && "Callback history unavailable. Showing polled orders.",
        result.flytUnavailable && "Just Eat feed unavailable."].filter(Boolean).join(" "));
      for (const notice of result.callbacks ?? []) {
        if (!events.current.some(e => e.eventId === notice.event_id))
          record("signed callback", {eventId:notice.event_id,id:notice.order_id,
            cancellation:notice.cancelled,receivedAt:notice.received_at});
      }
      for (const {id,status} of result.orders ?? []) {
        const before = previous.current.get(id);
        if (status === "cancelled" && before && before !== status)
          record("cancellation observed", {id, before, status,
            confirmedHere: events.current.some(e=>e.event==="confirmed" && e.id===id && e.status===status)});
        previous.current.set(id,status);
        if (!events.current.some(e => e.event === "received" && e.id === id && e.status === status))
          record("received", {id,status});
      }
    } catch (error) {
      const reason = error instanceof ConnectionIssue ? error.message : "";
      record(action + " failed" + (reason ? " · " + reason : ""));
      if (action === "connect" && reason === "code_format") {
        setMessage(issues["code_format"] ?? "Check the code.");
        return;
      }
      setTickets([]);
      setMode("error");
      setUrl("");
      setMessage(issues[reason] ?? (action === "update" ? "Status uncertain. Refresh before trying again." :
        "The connection request failed. Refresh to check its status."));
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
    <h2 className="font-bold">Luton · Developer kitchen</h2>
    <p>Test queue for 1jrrr-0 · No payment, refund, dispatch or customer messages.</p>
    <p role="status">{message || ({
      checking: "Checking access…", missing: "Test order credentials are missing on this server.",
      offline: "Disconnected. Select Connect test orders to verify access for Luton.",
      connected: "Connected · Test orders from the past 24 hours · Refreshes every 20 seconds",
      code: "Browser session verified. Choose Meal Deck → LUTON (1jrrr-0) on the approval page. Enter the one-time code here within 10 minutes.",
    } as Record<string,string>)[mode]}</p>
    <div className="flex flex-wrap gap-2">
      {(mode === "offline" || mode === "error") && <button type="button" className={button} disabled={busy}
        onClick={() => void run("authorize")}>Connect test orders</button>}
      {mode !== "code" && <button type="button" className={button} disabled={busy}
        onClick={() => void run("tickets")}>Refresh</button>}
      {["connected","code","error"].includes(mode) && <button type="button" className={button} disabled={busy}
        onClick={() => void run("disconnect")}>End local session</button>}
      <button type="button" className={button} onClick={download}>Download sanitised session log</button>
    </div>
    {url && <form className="flex flex-wrap items-center gap-3" onSubmit={e => {
      e.preventDefault();
      if (pending.current) return;
      const code = cleanCode(String(new FormData(e.currentTarget).get("code") ?? ""));
      if (!code) {
        setMessage("Nothing sent. " + (issues["code_format"] ?? "Check the code."));
        const field = e.currentTarget.elements.namedItem("code");
        if (field instanceof HTMLInputElement) { field.focus(); field.select(); }
        return;
      }
      setMessage("");
      e.currentTarget.reset();
      void run("connect", {code, state: new URL(url).searchParams.get("state") ?? ""});
    }}>
      <a href={url} target="_blank" rel="noreferrer" className="underline">Open approval page</a>
      <p className="w-full text-sm">Choose Allow, then copy only the text inside the code box. Paste it below in this tab. Keep the code private.</p>
      <input aria-label="One-time code" className="rounded border p-2" type="password" name="code"
        required disabled={busy} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="One-time code" />
      <button className={button} disabled={busy}>Verify connection</button>
    </form>}
    {mode === "connected" && !tickets.length && <p>No developer tickets in the past 24 hours.</p>}
    <div className="grid gap-3 md:grid-cols-2">
      {tickets.map(ticket => <article key={ticket.id} className="space-y-3 rounded-xl border p-4">
        <h3 className="font-bold">TEST · {ticket.channel} · #{ticket.id}</h3>
        <p>{label[ticket.status] ?? ticket.status} · {new Date(ticket.created).toLocaleString("en-GB")}</p>
        {ticket.status === "cancelled" && <p role="alert" className="rounded bg-red-800 p-3 font-bold text-white">
          CANCELLED · Stop preparation and handover
        </p>}
        {notifications.some(n=>n.order_id===ticket.id) && <p>Signed callback received · Status checked by polling</p>}
        <ul>{ticket.items.map((line,i) => <li key={i}>{line}</li>)}</ul>
        {ticket.totals.map(line => <div key={line}>{line}</div>)}
        <div className="flex flex-wrap gap-2">
          {!ticket.readOnly && (actions[ticket.status] ?? []).map(to => <button key={to} className={button} type="button"
            disabled={busy} onClick={() => {
              if (["cancelled","rejected","delivery_failed"].includes(to) &&
                !window.confirm("Mark test #" + ticket.id + " as " + label[to] + "?")) return;
              void run("update", {id:ticket.id,from:ticket.status,to});
            }}>{label[to]}</button>)}
          {!ticket.readOnly && !["cancelled","rejected","delivery_failed"].includes(ticket.status) &&
          <button type="button" disabled={busy} className={button} onClick={() => {
            const preview = window.open("", "_blank");
            if (!preview) { setMessage("Allow the print preview window and retry."); return; }
            preview.opener = null;
            preview.document.title = "TEST ONLY";
            const receipt = preview.document.createElement("pre");
            receipt.style.width = "48mm";
            receipt.style.overflowWrap = "anywhere";
            receipt.style.whiteSpace = "pre-wrap";
            receipt.textContent = ["TEST ONLY · DO NOT PREPARE", "LUTON #" + ticket.id,
              ...ticket.items, ...ticket.totals, "TEST ONLY · NO DISPATCH"].join("\n");
            preview.document.body.append(receipt);
            record("print dialog opened", {id:ticket.id});
            preview.print();
            if (window.confirm("Only confirm if the physical test slip for #" + ticket.id + " printed with all items and totals. Did you check it?"))
              record("staff confirmed paper receipt", {id:ticket.id});
            preview.close();
          }}>Print test receipt</button>}
        </div>
      </article>)}
    </div>
  </section>;
}
