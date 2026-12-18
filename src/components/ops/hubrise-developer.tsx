import { useCallback, useEffect, useRef, useState } from "react";
import { initializeMealDeckOpsClient } from "@/lib/mealdeck-ops-browser";
import { allowed, observe, label } from "../../../tools/hubrise-kds/actions.mjs";

import { cleanCode } from "../../../tools/hubrise-kds/code-input.mjs";

const when = (date: string) => new Date(date).toLocaleString("en-GB", {
  timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});
type Ticket = { readOnly?:boolean; signed?:boolean;
  steps?: string[]; pending?: boolean;
  financialLines?: string[];
  collection?: string; ref?: string; guest?: string; service?: string; notes?: string;
  confirmed?: string; due?: string; pickup?: boolean; courierManaged?: boolean; deliveryStatus?: string;
  eta?: string; carrier?: string; conflict?: boolean; id: string; channel: string; status: string; items: string[]; totals: string[]; created: string };
type Notification = { event_id:string; order_id:string; cancelled:boolean; received_at:string };
const callbackMessages = {
  absent:"No subscription found. Registration is available.",
  conflict:"An existing subscription differs. It has been left unchanged.",
  registered:"Subscription confirmed. Verify a fresh signed event from Developer Tools.",
  unknown:"Registration uncertain. Check again before making any changes.",
};
type Resources = {account_id?:string; account_name?:string; location_id?:string; location_name?:string;
  catalog_id?:string; catalog_name?:string; customer_list_id?:string; customer_list_name?:string};
type Result = { resources?: Resources; callbackAdmin?:boolean; callbackStatus?:keyof typeof callbackMessages; callbacks?:Notification[]; callbackUnavailable?:boolean; flytUnavailable?:boolean; ready?: boolean; configured?: boolean; connected?: boolean; url?: string; orders?: Ticket[] };
type Event = { eventId?:string; time: string; event: string; id?: string; status?: string };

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
  revoke_unconfirmed: "HubRise has not confirmed revocation. Your session is retained. Check HubRise Manager before retrying.",
  already_connected: "Disconnect the existing developer grant before starting another connection.",
  token_missing: "The connection was approved but the browser did not retain it.",
  staff: "MealDeck could not verify staff access. Sign in again and select Luton.",
};
class ConnectionIssue extends Error {}

export function HubriseDeveloper({ tenantId, locationId }: { tenantId: string; locationId: string }) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [mode, setMode] = useState("checking");
  const [url, setUrl] = useState("");
  const [resources,setResources]=useState<Resources>({});
  const popupTimer=useRef<number | undefined>(undefined);
  const popupWindow=useRef<Window | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [canManage,setCanManage] = useState(false);
  const [subscription,setSubscription] = useState<keyof typeof callbackMessages>();
  const pending = useRef(false);
  const memory = useRef(new Map<string,unknown>());
  const events = useRef<Event[]>([]);
  const record = (event: string, fields = {}) => {
    events.current.push({ time: new Date().toISOString(), event, ...fields });
    if (events.current.length > 1000) events.current.shift();
  };
  const run = useCallback(async (action: string, fields: Record<string,string> = {}) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    let confirmed = false;
    try {
      const db = await initializeMealDeckOpsClient();
      const session = (await db.auth.getSession()).data.session;
      if (!session) throw new ConnectionIssue("staff");
      const post = async (command: string, payload = {}): Promise<Result> => {
        const res = await fetch("/api/ops/hubrise", {
          method: "POST", cache: "no-store", credentials: "same-origin",
          headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
          body: JSON.stringify({ tenantId, locationId, action: command, ...payload }),
          signal: AbortSignal.timeout(40000),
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
      if (result.callbackStatus) {
        setSubscription(result.callbackStatus);
        record("developer subscription", {status:result.callbackStatus});
        if(action==="callback_check"||action==="callback_register")return;
      }
      if (!result.connected) setSubscription(undefined);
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
        if (action === "update" && fields["id"] && fields["to"]) {
          confirmed = true;
          record("confirmed", { id: fields["id"], status: fields["to"] });
          observe(memory.current, {id:fields["id"],status:fields["to"]}, record);
        }
        else record("connected");
        result = await post("tickets");
        if (!result.connected) throw new ConnectionIssue("token_missing");
      }
      setMode(result.connected ? "connected" : "offline");
      setResources(result.connected ? result.resources ?? {} : {});
      setCanManage(result.callbackAdmin === true);
      if (!result.connected) memory.current.clear();
      setMessage([result.callbackUnavailable && "Callback history unavailable. Showing polled orders.",
        result.flytUnavailable && "Just Eat feed unavailable."].filter(Boolean).join(" "));
      for (const notice of result.callbacks ?? []) {
        if (!events.current.some(e => e.eventId === notice.event_id))
          record("signed callback", {eventId:notice.event_id,id:notice.order_id,
            cancellation:notice.cancelled,receivedAt:notice.received_at});
      }
      setTickets((result.orders ?? []).map(ticket => ({
        ...observe(memory.current,ticket,(event, fields) => {
          record(event,fields);
          if (event === "received" && fields.status === "cancelled")
            record("cancellation observed on refresh",fields);
        }),
        signed: result.callbacks?.some(n=>n.order_id===ticket.id) ?? false
      })));
    } catch (error) {
      if (action === "callback_check" || action === "callback_register") {
        setSubscription("unknown");
        return;
      }
      const reason = error instanceof ConnectionIssue ? error.message : "";
      record((confirmed ? "refresh after confirmation" : action) + " failed" + (reason ? " · " + reason : ""));
      if (action === "connect" && reason === "code_format") {
        setMessage(issues["code_format"]!);
        return;
      }
      setTickets([]);
      setMode("error");
      setUrl("");
      setMessage(confirmed ? "Status saved. Refresh to reload orders. Do not repeat the update." : issues[reason] ?? (action === "update" ? "Status uncertain. Refresh before trying again." :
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

  useEffect(()=>()=>{if(popupTimer.current!==undefined)window.clearInterval(popupTimer.current);
    popupWindow.current?.close();},[]);
  const webApproval = !!url && new URL(url).searchParams.get("redirect_uri") ===
    "https://mealdeck.co.uk/api/ops/hubrise?oauth=developer";
  function openWebApproval(){
    if(popupTimer.current!==undefined)return;
    const popup=window.open(url,"mealdeck-hubrise-approval","popup,width=850,height=720");
    if(!popup){setMessage("Allow the HubRise approval window and try again.");return;}
    popupWindow.current=popup;
    const deadline=Date.now()+600000;
    const expected=new URL(url).searchParams.get("state");
    const finish=()=>{
      window.clearInterval(popupTimer.current);
      popupTimer.current=undefined;
      popupWindow.current=null;
      popup.close();
    };
    popupTimer.current=window.setInterval(()=>{
      if(popup.closed || Date.now()>=deadline){finish();setMessage("Approval window closed or expired. Start a new connection.");return;}
      let returned:URL;
      try{returned=new URL(popup.location.href);}catch{return;}
      if(returned.origin!==window.location.origin||returned.pathname!=="/api/ops/hubrise"||returned.searchParams.get("oauth")!=="developer")return;
      const state=returned.searchParams.get("state")??"";
      const code=cleanCode(returned.searchParams.get("code")??"");
      finish();
      if(returned.searchParams.has("error")||!code||!expected||state!==expected){
        setMessage("Approval cancelled or invalid. Start a new connection.");setMode("offline");setUrl("");return;
      }
      void run("connect",{code,state});
    },500);
  }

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
    <h2 className="font-bold">Luton · Developer orders only</h2>
    <p>Test queue for 1jrrr-0 · No payment, refund, dispatch or customer messages.</p>
    <p role="status">{message || ({
      checking: "Checking access…", missing: "Test order credentials are missing on this server.",
      offline: "Disconnected. Select Connect test orders to verify access for Luton.",
      connected: "Connected · Test orders from the past 24 hours · Refreshes every 20 seconds",
      code: webApproval ? "Choose Meal Deck → LUTON (1jrrr-0) and approve access. The kitchen will connect automatically." : "Choose Meal Deck → LUTON (1jrrr-0), then enter the one-time code within 10 minutes.",
    } as Record<string,string>)[mode]}</p>
    <div className="flex flex-wrap gap-2">
      {(mode === "offline" || mode === "error") && <button type="button" className={button} disabled={busy}
        onClick={() => void run("authorize")}>Connect test orders</button>}
      {mode !== "code" && <button type="button" className={button} disabled={busy}
        onClick={() => void run("tickets")}>Refresh</button>}
      {["connected","code","error"].includes(mode) && <button type="button" className={button} disabled={busy}
        onClick={() => void run("disconnect")}>{mode==="connected"?"Disconnect and revoke access":"End approval session"}</button>}
      <button type="button" className={button} onClick={download}>Download sanitised session log</button>
    </div>
    <a href="https://manager.hubrise.com" target="_blank" rel="noopener noreferrer" className="underline">HubRise Manager</a>
    {mode === "connected" && <dl className="grid grid-cols-1 gap-1 sm:grid-cols-2 text-sm">
      <div><dt>Account</dt><dd>{resources.account_name||"Meal Deck"} ({resources.account_id||"1jrrr"})</dd></div>
      <div><dt>Location</dt><dd>{resources.location_name||"LUTON"} ({resources.location_id||"1jrrr-0"})</dd></div>
      {resources.catalog_id && <div><dt>Catalogue</dt><dd>{resources.catalog_name} ({resources.catalog_id})</dd></div>}
      {resources.customer_list_id && <div><dt>Customer list</dt><dd>{resources.customer_list_name} ({resources.customer_list_id})</dd></div>}
      <div><dt>Scope</dt><dd>Location orders (read/write)</dd></div>
    </dl>}
    {mode === "connected" && canManage && <div className="space-y-2">
      <button type="button" className={button} disabled={busy}
        onClick={()=>void run("callback_check")}>Check developer callback</button>
      {subscription && <p role="status">{callbackMessages[subscription]}</p>}
      {subscription === "absent" && <button type="button" className={button} disabled={busy}
        onClick={()=>{
          if (window.confirm("Send Luton developer order creation and update events to mealdeck.co.uk?"))
            void run("callback_register");
        }}>Register developer callback</button>}
    </div>}
    {url && webApproval && <button type="button" className={button} disabled={busy} onClick={openWebApproval}>Approve in HubRise</button>}
    {url && !webApproval && <form className="flex flex-wrap items-center gap-3" onSubmit={e => {
      e.preventDefault();
      if (pending.current) return;
      const code = cleanCode(String(new FormData(e.currentTarget).get("code") ?? ""));
      if (!code) {
        setMessage("Nothing sent. " + issues["code_format"]!);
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
    <TicketGrid tickets={tickets} busy={busy} test
      move={(ticket,to,minutes) => void run("update",{id:ticket.id,from:ticket.status,to,...(minutes ? {minutes} : {})})}
      report={setMessage} log={record} />
  </section>;
}

function TicketGrid({tickets,busy,test,move,report,log}: {
  tickets:Ticket[]; busy:boolean; test:boolean; move:(ticket:Ticket,to:string,minutes?:string)=>void;
  report:(text:string)=>void; log:(event:string,fields:{id:string})=>void;
}) {
  const button="md-ops-button md-ops-secondary";
  const [times,setTimes] = useState<Record<string,string>>({});
  return <div className="grid gap-3 md:grid-cols-2">
      {tickets.map(ticket => <article key={ticket.id} className="min-w-0 space-y-3 rounded-xl border p-4 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={"rounded-md px-3 py-1 text-sm font-bold " +
            (ticket.channel==="Uber Eats" ? "bg-emerald-100 text-emerald-950" :
              ticket.channel==="Just Eat" ? "bg-orange-100 text-orange-950" : "bg-sky-100 text-sky-950")}>
            {test && "TEST · "}{ticket.channel}
          </span>
          <time dateTime={ticket.created}>{when(ticket.created)}</time>
        </div>
        <h3 className="text-2xl font-black">{ticket.collection ? "Collection" : ticket.ref ? "Order" : "Ticket"} #{ticket.collection || ticket.ref || ticket.id}</h3>
        {ticket.ref && ticket.collection && ticket.ref !== ticket.collection && <p>Order #{ticket.ref}</p>}
        {(ticket.collection || ticket.ref) && <p className="text-sm">Ticket #{ticket.id}</p>}
        {ticket.guest && <p className="font-bold">{ticket.guest}</p>}
        <p>{label[ticket.status] ?? ticket.status}{ticket.service && " · "+ticket.service.replaceAll("_"," ")}</p>
        {ticket.due && <p className="font-bold">{ticket.confirmed ? "Confirmed" : "Requested"} {ticket.pickup || ticket.service!=="delivery" ? "pickup" : "delivery"} {when(ticket.due)}</p>}
        {ticket.courierManaged && <div className="rounded-lg border p-2">
          {ticket.carrier || "Platform courier"} · {ticket.deliveryStatus?.replaceAll("_"," ") || "Waiting for update"}
          {ticket.eta && <p>Estimated pickup {when(ticket.eta)}</p>}
          <p className="text-sm">Courier updates collection and delivery. Do not book a second driver.</p>
        </div>}
        {ticket.pending && <p role="status">Waiting for confirmation. Check the platform before retrying.</p>}
        {!test && ticket.channel==="Just Eat" && <p>Confirm acceptance on the OrderPad. Preparation and ready are kitchen stages.</p>}
        {ticket.conflict && <p role="alert">Conflicting order updates. Check the original order before any further action.</p>}
        {ticket.notes && <p className="rounded bg-amber-100 p-2 text-amber-950">{ticket.notes}</p>}
        {test && ticket.signed && <p>Signed callback received · Status checked by polling</p>}
        {ticket.status==="cancelled" && <p role="alert">Stop preparation. Verify refund separately.</p>}
        <ul>{ticket.items.map((line,i) => <li key={i}>{line}</li>)}</ul>
        {ticket.financialLines?.map((line,i)=><div key={i} className="text-sm">{line}</div>)}
        {ticket.totals.map(line => <div key={line}>{line}</div>)}
        <div className="flex flex-wrap gap-2">
          {!ticket.readOnly && (test ? allowed(ticket) : ticket.steps ?? []).includes("accepted") &&
            <label className="block w-full text-sm font-medium">
              {ticket.pickup || ticket.service!=="delivery" ? "Ready for pickup" : "Delivery to customer"}
              <select className="ml-2 rounded border bg-white p-2 text-slate-950"
                value={times[ticket.id] ?? ""} disabled={busy}
                onChange={e=>setTimes({...times,[ticket.id]:e.target.value})}>
                <option value="">{ticket.due ? "Keep requested time" : "Choose minutes from now"}</option>
                {[5,10,15,20,25,30,35,40,45,50,60,75,90,120].map(n=>
                  <option key={n} value={n}>{n} min</option>)}
              </select>
            </label>}
          {!ticket.readOnly && (test ? allowed(ticket) : ticket.pending || ticket.conflict ? [] : ticket.steps ?? []).map(to => <button key={to} className={button} type="button"
            disabled={busy} onClick={() => {
              if (["cancelled","rejected","delivery_failed"].includes(to) &&
                !window.confirm((test ? "Mark test #" : "Update marketplace order #") + ticket.id + " as " + label[to] + "?")) return;
              const minutes=to==="accepted" ? times[ticket.id] : undefined;
              if(to==="accepted" && !minutes && !(ticket.due && Date.parse(ticket.due)>Date.now())){
                report("Choose a future pickup or delivery time before accepting.");
                return;
              }
              move(ticket,to,minutes);
            }}>{label[to]}</button>)}
          {!ticket.readOnly && <button type="button" disabled={busy} className={button} onClick={() => {
            if (ticket.pending || ticket.conflict || ["cancelled","rejected","delivery_failed"].includes(ticket.status)) {
              report("Printing blocked. Check the original order."); return;
            }
            const preview = window.open("", "_blank");
            if (!preview) { report("Allow the print preview window and retry."); return; }
            preview.opener = null;
            preview.document.title = test ? "TEST ONLY" : "MealDeck Luton";
            const receipt = preview.document.createElement("pre");
            if (test) receipt.style.width = "48mm";
            receipt.style.whiteSpace = "pre-wrap";
            receipt.style.overflowWrap = "anywhere";
            receipt.textContent = [test ? "TEST ONLY · DO NOT PREPARE" : "MEALDECK LUTON", "LUTON #" + ticket.id,
              ticket.channel, when(ticket.created), label[ticket.status],
              ticket.collection && "Collection #"+ticket.collection, ticket.ref && "Order #"+ticket.ref,
              ticket.guest, ticket.service, ticket.due && "Due "+when(ticket.due), ticket.notes,
              ticket.courierManaged && "Platform courier · no extra booking",
              ...ticket.items, ...(ticket.financialLines??[]), ...ticket.totals, test && "TEST ONLY · NO DISPATCH"].filter(Boolean).join("\n");
            preview.document.body.append(receipt);
            log("print dialog opened", {id:ticket.id});
            preview.print();
            if (test && window.confirm("Did you check the physical slip for #" + ticket.id + " including all items and totals?"))
              log("staff confirmed paper receipt", {id:ticket.id});
          }}>{test ? "Print test receipt" : "Print kitchen copy"}</button>}
        </div>
      </article>)}
    </div>;
}

export function LutonMarket({tenantId,locationId}:{tenantId:string;locationId:string}) {
  const [tickets,setTickets]=useState<Ticket[]>([]);
  const [message,setMessage]=useState("Checking marketplace access…");
  const [busy,setBusy]=useState(false);
  const pending=useRef(false);
  const [connection,setConnection]=useState("");
  const [productionResources,setProductionResources]=useState<Resources>({});
  const [grantPhase,setGrantPhase]=useState("");
  const [receiverReadiness,setReceiverReadiness]=useState("");
  const approvalTimer=useRef<number|undefined>(undefined);
  const approvalWindow=useRef<Window|null>(null);
  useEffect(()=>()=>{window.clearInterval(approvalTimer.current);approvalWindow.current?.close()},[]);
  const control=useCallback(async(action:string,fields:Record<string,string>={},popup?:Window|null):Promise<void>=>{
    if(pending.current){popup?.close();return;}
    pending.current=true;setBusy(true);
    if(action==="market_check")setReceiverReadiness("");
    try{
      const db=await initializeMealDeckOpsClient();
      const session=(await db.auth.getSession()).data.session;
      if(!session)throw Error();
      const res=await fetch("/api/ops/hubrise",{method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
        body:JSON.stringify({tenantId,locationId,action,...fields}),signal:AbortSignal.timeout(40000)});
      const result=await res.json();
      if(!res.ok)throw new ConnectionIssue(typeof result?.reason==="string"?result.reason:"staff");
      setGrantPhase(result.phase??"");setConnection(result.subscription??"");setProductionResources(result.resources??{});
      if(action==="market_check")setReceiverReadiness(result.receiverReadiness??"");
      if(action==="market_disconnect"){setTickets([]);setMessage("Disconnected from the MealDeck production grant. Manage outstanding orders in their original apps.");}
      if(action==="market_authorize"){
        if(!popup||!result.url)throw Error();
        const approval=new URL(result.url);
        const state=approval.searchParams.get("state");
        if(approval.origin!=="https://manager.hubrise.com"||!state||approval.searchParams.get("redirect_uri")!==
          "https://mealdeck.co.uk/api/ops/hubrise?oauth=production")throw Error();
        approvalWindow.current=popup;popup.location.href=approval.href;
        const deadline=Date.now()+600000;
        approvalTimer.current=window.setInterval(()=>{
          const stop=()=>{window.clearInterval(approvalTimer.current);approvalTimer.current=undefined;approvalWindow.current=null;popup.close()};
          if(popup.closed||Date.now()>=deadline){stop();setConnection("approval_closed");return;}
          // The approval code is one-use. Do not close the popup while
          // another staff request owns the action lock.
          if(pending.current)return;
          let returned:URL;
          try{returned=new URL(popup.location.href)}catch{return}
          if(returned.origin!==window.location.origin||returned.pathname!=="/api/ops/hubrise"||
             returned.searchParams.get("oauth")!=="production")return;
          const code=cleanCode(returned.searchParams.get("code")??"");
          const returnedState=returned.searchParams.get("state")??"";
          stop();
          if(!code||returnedState!==state||returned.searchParams.has("error")){setConnection("approval_closed");return;}
          void control("market_connect",{code,state});
        },500);
      }
    }catch(error){
      popup?.close();
      const reason=error instanceof ConnectionIssue?error.message:"unknown";
      setConnection(reason);
      if(reason==="receiver_unconfigured"||reason==="receiver_unavailable")setReceiverReadiness(reason);
      if(action==="market_disconnect"||(action==="market_connect"&&!["receiver_unconfigured","receiver_unavailable"].includes(reason)))setGrantPhase("uncertain");
    }finally{pending.current=false;setBusy(false)}
  },[tenantId,locationId]);
  const load=useCallback(async(ticket?:Ticket,to?:string,minutes?:string)=>{
    if(pending.current||approvalTimer.current!==undefined)return;
    pending.current=true;
    setBusy(true);
    try{
      const db=await initializeMealDeckOpsClient();
      const session=(await db.auth.getSession()).data.session;
      if(!session)throw Error();
      const post=async(payload:object)=>{
        const response=await fetch("/api/ops/hubrise",{
          method:"POST",credentials:"same-origin",cache:"no-store",
          headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
          body:JSON.stringify({tenantId,locationId,...payload}),signal:AbortSignal.timeout(18000),
        });
        if(!response.ok)throw Error();
        return response.json();
      };
      if(ticket && to)await post({action:"market_update",id:ticket.id,from:ticket.status,to,minutes});
      const result=await post({action:"market_list"});
      if(!Array.isArray(result.orders))throw Error();
      setTickets(result.orders);
      setMessage(result.write?"Check the platform for courier and refund changes.":"Read only. Use the platform to manage orders.");
    }catch{
      setTickets([]);
      setMessage("Marketplace status unconfirmed. Check the original app before preparing or repeating an action.");
    }finally{pending.current=false;setBusy(false)}
  },[tenantId,locationId]);
  useEffect(()=>{
    void load();
    const refresh=()=>{if(!document.hidden)void load()};
    const timer=window.setInterval(refresh,15000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",refresh)};
  },[load]);
  return <section className="md-ops-card space-y-3 p-4" aria-busy={busy}>
    <h2 className="font-bold">Luton · Platform deliveries</h2>
    <p role="status">{message}</p>
    <button type="button" className="md-ops-button md-ops-secondary" disabled={busy} onClick={()=>void load()}>Refresh deliveries</button>
    <details>
      <summary>Production connection · designated owner only</summary>
      <p>Expected Meal Deck Luton (account 175yq, location 175yq-0). Location-scoped order access.</p>
      {productionResources.location_id && <dl className="text-sm">
        <dt>Verified resources</dt><dd>{productionResources.account_name} ({productionResources.account_id}), {productionResources.location_name} ({productionResources.location_id})</dd>
        {productionResources.catalog_id && <dd>Catalogue: {productionResources.catalog_name} ({productionResources.catalog_id})</dd>}
        {productionResources.customer_list_id && <dd>Customer list: {productionResources.customer_list_name} ({productionResources.customer_list_id})</dd>}
      </dl>}
      <a href="https://manager.hubrise.com" target="_blank" rel="noopener noreferrer" className="underline">HubRise Manager</a>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="md-ops-button md-ops-secondary" disabled={busy}
          onClick={()=>void control("market_check")}>Check connection and callback</button>
        {grantPhase==="disconnected" && receiverReadiness==="ready" && <button type="button" className="md-ops-button md-ops-primary" disabled={busy}
          onClick={()=>{const popup=window.open("about:blank","mealdeck-hubrise-production","popup,width=850,height=720");
            if(!popup){setConnection("popup_blocked");return;}void control("market_authorize",{},popup)}}>Connect to HubRise</button>}
        {["connected","authorising","revoking"].includes(grantPhase) && <button type="button"
          className="md-ops-button md-ops-secondary" disabled={busy}
          onClick={()=>{if(window.confirm("Disconnect the MealDeck production grant? Active platform orders must be managed in their original apps.")){
            window.clearInterval(approvalTimer.current);approvalTimer.current=undefined;approvalWindow.current?.close();
            void control("market_disconnect");
          }}}>Disconnect and revoke access</button>}
        {connection==="absent" && (grantPhase==="connected"||!grantPhase) && (!grantPhase||receiverReadiness==="ready") && <button type="button" className="md-ops-button md-ops-primary" disabled={busy}
          onClick={()=>{if(window.confirm("Register production order notifications for MealDeck Luton 175yq-0?"))
            void control("market_register")}}>Register production callback</button>}
      </div>
      {receiverReadiness && <p role="status">{receiverReadiness==="ready" ? "Production receiver prerequisites verified. This does not activate live order routing." :
        receiverReadiness==="receiver_unconfigured" ? "Production receiver not configured. Confirm the Luton approval and exact platform courier mappings with your administrator." :
        "Production queue unavailable. Connection and registration are paused; disconnection remains available."}</p>}
      <p role="status">{connection==="registered" ? "Subscription confirmed. Verify receipt with a controlled order." :
        connection==="absent" ? "No subscription found." : connection==="conflict" ? "Location or subscription mismatch. Nothing changed." :
        connection==="popup_blocked" ? "Allow the HubRise approval window and try again." :
        connection==="approval_closed" ? "Approval cancelled or expired. End the approval session before trying again." :
        connection==="revoke_unconfirmed" ? "Revocation uncertain. No new work will start. Check connection before retrying." :
        connection==="managed_connection_unavailable" ? "Managed production connection has not been configured." :
        connection==="receiver_unconfigured"||connection==="receiver_unavailable" ? "Connection paused until receiver readiness is verified. Recheck after configuration." :
        grantPhase==="disconnected" ? "Disconnected. Connect to HubRise to approve the Luton grant." :
        grantPhase==="exchanging"||grantPhase==="uncertain" ? "Exchange outcome needs reconciliation. Check HubRise before retrying." :
        grantPhase==="authorising" ? "Approve access in HubRise." :
        connection ? "Check HubRise before retrying." : ""}</p>
    </details>
    <TicketGrid tickets={tickets} busy={busy} test={false} report={setMessage} log={()=>{}}
      move={(ticket,to,minutes)=>void load(ticket,to,minutes)} />
  </section>;
}
