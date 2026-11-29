import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Search, Store, AlertCircle } from "lucide-react";
import { fetchMarketplaceBoard, type MarketplaceBoard, type MarketplaceBoardOrder } from "@/lib/mealdeck-marketplace-board";
import { MARKETPLACE_LABELS, MARKETPLACE_STATE_LABELS } from "@/lib/mealdeck-marketplace";
import { OpsRequestError } from "@/lib/mealdeck-ops-browser";

type Source="all"|keyof typeof MARKETPLACE_LABELS;
type View="active"|"review"|"completed"|"all";
const money=(pence:number)=>new Intl.NumberFormat("en-GB",{style:"currency",currency:"GBP"}).format(pence/100);
const when=(at:string)=>new Date(at).toLocaleString("en-GB",{timeZone:"Europe/London",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
const completed=(order:MarketplaceBoardOrder)=>["handed_over","cancelled"].includes(order.marketplace.platform_state);

export function MarketplaceOrderCard({order,fresh}:{order:MarketplaceBoardOrder;fresh:boolean}){
  const source=MARKETPLACE_LABELS[order.marketplace.platform];
  const state=order.marketplace.platform_state;
  const verified=fresh&&order.kitchen_eligible&&order.payment_status==="provider_prepaid"&&
    ["accepted","preparing","ready"].includes(state)&&!order.hold_reason&&
    (!order.not_before||Date.parse(order.not_before)<=Date.now());
  return <article className="md-ops-card min-w-0 space-y-4 p-4 sm:p-5" aria-label={source+" order "+order.marketplace.display_reference}>
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-xs font-bold uppercase tracking-wide md-ops-muted">{source} · {order.brand_name??order.station_name}</p>
        <h3 className="mt-1 break-all font-mono text-2xl font-black md-ops-ink">{order.marketplace.display_reference}</h3>
        <p className="mt-1 text-xs md-ops-muted">Placed {when(order.placed_at)} UK · {order.station_name}</p>
      </div>
      <span className="rounded-lg border px-3 py-2 text-sm font-bold md-ops-ink">{MARKETPLACE_STATE_LABELS[state]}</span>
    </header>
    <div className={"rounded-xl border p-3 text-sm "+(verified?"border-emerald-300 bg-emerald-50 text-emerald-950":"border-amber-300 bg-amber-50 text-amber-950")}>
      <p className="font-bold">{state==="cancelled"?"Cancelled — do not prepare or hand over":state==="handed_over"?"Handed over on the marketplace":verified?"Confirmed for kitchen preparation":"Review in "+source}</p>
      <p className="mt-1">{!fresh?"Refresh the feed before relying on this status.":order.hold_reason==="stale_intake"?"This order arrived late. Check its current status in the merchant app before preparing.":order.hold_reason?"This order changed or returned conflicting status. Check the original order before preparing it.":order.not_before&&Date.parse(order.not_before)>Date.now()?"Scheduled preparation starts "+when(order.not_before)+" UK.":order.payment_status!=="provider_prepaid"?"Payment needs verification in the marketplace. Do not collect a second payment or treat this as a paid MealDeck order.":state==="new"?"Received by MealDeck. Confirm acceptance in the marketplace before preparing.":"Marketplace prepayment recorded. Its settlement stays with "+source+"."}</p>
    </div>
    <dl className="grid grid-cols-2 gap-3 text-sm">
      <div><dt className="md-ops-muted">Collection / delivery</dt><dd className="font-bold md-ops-ink">{order.fulfilment==="platform_delivery"?source+" courier":order.fulfilment==="merchant_delivery"?"Merchant delivery":"Customer collection"}</dd></div>
      <div><dt className="md-ops-muted">Marketplace total</dt><dd className="font-bold md-ops-ink">{money(order.total_pence)}</dd></div>
    </dl>
    {order.fulfilment==="platform_delivery"&&<p className="text-xs font-semibold md-ops-muted">The marketplace arranges the driver. Do not request another courier.</p>}
    {order.fulfilment==="merchant_delivery"&&<p className="text-xs font-semibold md-ops-muted">Arrange delivery through the original merchant workflow until this store’s dispatch connection is verified.</p>}
    <ul className="space-y-3 border-y py-3">
      {order.items.map(item=><li key={item.externalLineId} className="min-w-0">
        <p className="font-black md-ops-ink [overflow-wrap:anywhere]"><span className="mr-2 tabular-nums">{item.quantity}×</span>{item.name}</p>
        {item.modifiers.length>0&&<ul className="ml-5 mt-1 list-disc space-y-1 text-sm md-ops-text">{item.modifiers.map((modifier,index)=><li key={index} className="[overflow-wrap:anywhere]">{modifier.quantity}× {modifier.name}</li>)}</ul>}
        {item.notes&&<p className="mt-2 whitespace-pre-wrap rounded-lg border p-2 text-sm md-ops-text [overflow-wrap:anywhere]">Item note: {item.notes}</p>}
      </li>)}
    </ul>
    {order.notes&&<div className="rounded-xl border p-3 text-sm md-ops-text"><strong>Order notes</strong><p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{order.notes}</p></div>}
    <footer className="space-y-1 text-xs md-ops-muted">
      <p>Accept, reject and update this order in the {source} merchant app.</p>
      <p>Last source update: {order.marketplace.confirmed_at?when(order.marketplace.confirmed_at)+" UK":"Not verified"}. Handover does not confirm customer delivery.</p>
    </footer>
  </article>;
}

export function OpsMarketplaceKitchenPanel({tenantId,locationId,active=true}:{tenantId:string;locationId:string;active?:boolean}){
  const [board,setBoard]=useState<MarketplaceBoard|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [source,setSource]=useState<Source>("all");
  const [view,setView]=useState<View>("active");
  const [query,setQuery]=useState("");
  const [now,setNow]=useState(Date.now);
  const sequence=useRef(0);
  const fetching=useRef(false);
  const refresh=useCallback(async()=>{
    if(fetching.current)return;
    fetching.current=true;const current=++sequence.current;
    setLoading(true);setError("");
    try{
      const result=await fetchMarketplaceBoard(tenantId,locationId);
      if(current!==sequence.current)return;
      setBoard(result);setNow(Date.now());
    }catch(reason){
      if(current!==sequence.current)return;
      setBoard(null);
      setError(reason instanceof OpsRequestError&&reason.code==="unconfigured"
        ?"The marketplace feed needs setup for this kitchen. Continue using the merchant apps."
        :reason instanceof Error?reason.message:"The marketplace feed is unavailable. Check the merchant apps.");
    }finally{if(current===sequence.current){fetching.current=false;setLoading(false);}}
  },[tenantId,locationId]);
  useEffect(()=>{
    if(!active)return;
    void refresh();
    const timer=window.setInterval(()=>{setNow(Date.now());if(document.visibilityState==="visible")void refresh();},20_000);
    return()=>{window.clearInterval(timer);};
  },[active,refresh]);
  useEffect(()=>()=>{sequence.current++;fetching.current=false;},[]);
  const renderTime=Math.max(now,Date.now());
  const fresh=!!board&&renderTime-Date.parse(board.server_time)<=60_000&&Date.parse(board.server_time)<=renderTime+5_000;
  const orders=useMemo(()=>{
    const term=query.trim().toLocaleLowerCase("en-GB");
    return (board?.orders??[]).filter(order=>
      (source==="all"||order.marketplace.platform===source)&&
      (view==="all"||(view==="completed"?completed(order):view==="review"?!completed(order)&&!order.kitchen_eligible:!completed(order)))&&
      (!term||[order.marketplace.display_reference,order.brand_name??"",order.station_name,order.notes??"",...order.items.flatMap(i=>[i.name,i.notes??"",...i.modifiers.map(m=>m.name)])].join(" ").toLocaleLowerCase("en-GB").includes(term)));
  },[board,source,view,query]);
  return <section aria-label="Marketplace kitchen orders" className="space-y-4">
    <div className="md-ops-card space-y-4 p-4 sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="flex items-center gap-2 text-xl font-black md-ops-ink"><Store size={22}/>Marketplace orders</h2><p className="mt-1 text-sm md-ops-muted">Deliveroo, Uber Eats and Just Eat · complete food and source status in one view</p></div>
        <button type="button" className="md-ops-button md-ops-secondary" disabled={loading} onClick={()=>void refresh()}><RefreshCw size={17}/>{loading?"Refreshing…":"Refresh orders"}</button>
      </header>
      <div role="group" aria-label="Marketplace source" className="flex flex-wrap gap-2">
        {(["all",...Object.keys(MARKETPLACE_LABELS)] as Source[]).map(value=><button key={value} type="button" aria-pressed={source===value} onClick={()=>setSource(value)} className={"md-ops-button "+(source===value?"md-ops-primary":"md-ops-secondary")}>{value==="all"?"All marketplaces":MARKETPLACE_LABELS[value]}</button>)}
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_220px]">
        <label className="text-sm font-semibold md-ops-ink"><span className="flex items-center gap-2"><Search size={15}/>Find an order or dish</span><input className="md-ops-field mt-1 w-full" value={query} maxLength={200} onChange={event=>setQuery(event.target.value)} placeholder="Reference, dish, brand or note"/></label>
        <label className="text-sm font-semibold md-ops-ink">Show<select className="md-ops-field mt-1 w-full" value={view} onChange={event=>setView(event.target.value as View)}><option value="active">Active orders</option><option value="review">Needs review</option><option value="completed">Handed over / cancelled</option><option value="all">All loaded orders</option></select></label>
      </div>
      {board&&<p className="text-xs md-ops-muted">{orders.length} matching orders · {board.connections.filter(c=>c.observe_enabled&&c.commissioned_at).length} configured store feeds · checked {when(board.server_time)} UK</p>}
      {error&&<p role="alert" className="md-ops-status md-ops-status-error"><AlertCircle size={18}/>{error}</p>}
      {board&&!fresh&&<p role="alert" className="md-ops-status md-ops-status-error">This feed is out of date. Refresh or check the original merchant apps.</p>}
      {board&&(board.has_more||board.connections_limited||board.held_events_limited)&&<p role="status" className="text-sm font-semibold md-ops-muted">This view has reached its display limit. Check the merchant apps for older or additional orders.</p>}
      {board&&board.connections.length===0&&<p role="status" className="text-sm md-ops-muted">No marketplace store feeds have been commissioned for this kitchen. Your existing merchant apps remain the order source.</p>}
    </div>
    {!!board?.held_events.length&&<section className="md-ops-card border-amber-300 bg-amber-50 p-4" aria-label="Marketplace orders requiring review"><h3 className="font-bold md-ops-ink">Check these orders in the merchant apps</h3><p className="mt-1 text-sm md-ops-muted">The source event needs payment, timing or order-detail review before it can become kitchen work.</p><ul className="mt-3 space-y-2">{board.held_events.filter(e=>source==="all"||e.platform===source).map(event=><li key={event.connector_id+":"+event.external_order_id} className="break-all text-sm md-ops-ink"><strong>{MARKETPLACE_LABELS[event.platform]}</strong> · {event.external_order_id} · {when(event.received_at)} UK</li>)}</ul></section>}
    {loading&&!board&&!error&&<p role="status" className="p-4 md-ops-muted">Checking the authorised marketplace feed…</p>}
    {board&&orders.length===0&&<p role="status" className="md-ops-card p-5 text-sm md-ops-muted">No orders match this view. Try another source or clear the search.</p>}
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">{orders.map(order=><MarketplaceOrderCard key={order.order_id} order={order} fresh={fresh}/>)}</div>
  </section>;
}
