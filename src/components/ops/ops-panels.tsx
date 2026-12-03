import {Fragment,useEffect,useState,type ReactNode} from "react";
import {
  AlertCircle,ClipboardList,ShieldCheck,
} from "lucide-react";
import {opsRpc} from "@/lib/mealdeck-ops-browser";
import {reviewOrderExceptions} from "@/lib/mealdeck-ops-alerts";
import {orderDisplayNumber} from "@/lib/mealdeck-order-number";
import {
  opsCheckoutDisplayStatus,
  parseOpsCheckoutExpirations,
} from "@/lib/mealdeck-expired-checkout";
import {OPS_PERMISSIONS,type OpsPermission} from "@/lib/mealdeck-ops-access";
import {penceToPounds,poundsToPence,packCostPerBaseUnit,estimatedRecipeMargin,cleanDailySeries,recordedAverageOrderPence} from "@/lib/mealdeck-ops-math";
import type {
  OpsMenuItem,OpsIngredient,OpsOrder,OpsOrderLine,
  OpsCost,OpsRecipeCost,
  OpsAnalytics,OpsStaff,OpsLocation,OpsBrandSales,OpsAudit,
} from "@/lib/mealdeck-ops-types";

const field="md-ops-field";
const primary="md-ops-button md-ops-primary";
const secondary="md-ops-button md-ops-secondary";
const card="md-ops-card p-5";
const empty="md-ops-empty px-5 py-8 text-center text-sm";

type Common={
  tenantId:string;locationId:string;
  can:(permission:OpsPermission)=>boolean;
  canGlobal:(permission:OpsPermission)=>boolean;
  reload:()=>Promise<void>;
  notice:(message:string)=>void;
};
function Labelled({label,children}:{label:string;children:ReactNode}){
  return <label className="block text-sm font-semibold md-ops-text">
    {label}<span className="mt-2 block">{children}</span>
  </label>;
}
function Status({label}:{label:string}){
  return <span className="rounded-full md-ops-soft px-2.5 py-1 text-xs font-bold uppercase tracking-wide md-ops-text">{label}</span>;
}
function useCommit({reload,notice}:Pick<Common,"reload"|"notice">){
  const[busy,setBusy]=useState(false);
  const[error,setError]=useState("");
  async function commit(work:()=>Promise<unknown>,success:string){
    setBusy(true);setError("");
    try{
      await work();
      await reload();
      notice(success);
    }catch(reason){
      setError(reason instanceof Error?reason.message:"Unable to save. Please retry.");
    }finally{setBusy(false);}
  }
  return{busy,error,commit};
}
function ErrorRow({error}:{error:string}){
  return error?<p role="alert" className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-800">
    <AlertCircle className="mt-0.5 size-4 shrink-0"/>{error}
  </p>:null;
}

export { OpsMenuPanel } from "./menu-manager";

export function OpsOrdersPanel({
  orders,tenantId,locationId,
}:{orders:OpsOrder[];tenantId:string;locationId:string}){
  const[selected,setSelected]=useState("");
  const [query,setQuery]=useState("");
  const[lines,setLines]=useState<OpsOrderLine[]>([]);
  const[loading,setLoading]=useState(false);
  const[error,setError]=useState("");
  // Only the independent database can confirm an expired, unpaid checkout.
  // Do not infer it from the order's age, or mutate the canonical payment status.
  const pendingIds = orders
    .filter(row => row.source==="mealdeck" && row.status==="payment_pending" &&
      row.paid_at===null && /^[a-f0-9-]{36}$/i.test(row.order_id))
    .map(row => row.order_id);
  const pendingKey = pendingIds.slice(0,500).join(",");
  const scopeKey = tenantId + ":" + locationId + ":" + pendingKey;
  const[expiryResult,setExpiryResult]=useState<{
    scopeKey:string; expired:ReadonlySet<string>; unavailable:boolean;
  } | null>(null);
  useEffect(()=>{
    let mounted=true;
    if(!pendingKey){
      setExpiryResult({scopeKey,expired:new Set(),unavailable:false});
      return;
    }
    setExpiryResult(null);
    let reading=false;
    const refresh=async()=>{
      if(reading || document.visibilityState==="hidden") return;
      reading=true;
      try{
        const ids=pendingKey.split(",");
        const response=await opsRpc<unknown>("mealdeck_ops_checkout_expirations",{
          p_tenant:tenantId,p_location:locationId,p_orders:ids,
        });
        const expired=parseOpsCheckoutExpirations(response,ids);
        if(mounted) setExpiryResult({
          scopeKey,expired:expired??new Set(),unavailable:expired===null,
        });
      }catch{
        if(mounted) setExpiryResult({scopeKey,expired:new Set(),unavailable:true});
      }finally{reading=false;}
    };
    void refresh();
    const timer=window.setInterval(refresh,60_000);
    document.addEventListener("visibilitychange",refresh);
    window.addEventListener("online",refresh);
    return()=>{
      mounted=false;window.clearInterval(timer);
      document.removeEventListener("visibilitychange",refresh);
      window.removeEventListener("online",refresh);
    };
  },[scopeKey,tenantId,locationId,pendingKey]);
  const expiryReady=expiryResult?.scopeKey===scopeKey ? expiryResult : null;
  const alerts=reviewOrderExceptions(orders,new Date().toISOString(),{limit:8,confirmedExpired:expiryReady?.expired ?? new Set<string>()});
  const labels=new Map(orders.map(row=>[row.order_id,orderDisplayNumber(row.order_number,row.order_id.slice(0,8).toUpperCase())]));
  const orderLabel=(id:string)=>labels.get(id) ?? "";
  const match=query.trim().replace(/^#/,"").toLowerCase();
  const visibleOrders=orders.filter(row=>orderLabel(row.order_id).toLowerCase().includes(match));
  const detailId=visibleOrders.some(row=>row.order_id===selected) ? selected : "";
  useEffect(()=>{
    if(!detailId) return;
    let current=true;
    setLoading(true);setError("");setLines([]);
    void opsRpc<OpsOrderLine[]>("mealdeck_ops_order_lines",{
      p_tenant:tenantId,p_location:locationId,p_order:detailId,
    }).then(rows=>{
      if(current) setLines(Array.isArray(rows)?rows:[]);
    }).catch(reason=>{
      if(current) setError(reason instanceof Error?reason.message:"Order items unavailable.");
    }).finally(()=>{if(current)setLoading(false);});
    return ()=>{current=false;};
  },[detailId,tenantId,locationId]);
  function selectOrder(id:string){
    setLines([]);setError("");setLoading(true);setSelected(selected===id?"":id);
  }
  return <section className={card}>
    <div className="flex items-start gap-3">
      <ClipboardList className="mt-1 size-6 md-ops-accent"/>
      <div><h2 className="text-xl font-black">Order history</h2>
        <p className="mt-1 text-sm md-ops-muted">MealDeck order records. An expired unpaid checkout is not a sale and never releases an order to KDS. Status labels use the private server payment ledger, not an order-age guess.</p>
        {expiryReady?.unavailable && pendingIds.length>0 && (
          <p className="mt-2 text-xs md-ops-muted" role="status">
            Expiry verification is unavailable. Pending orders remain labelled as pending until the dedicated MealDeck database is checked.
          </p>
        )}
        {pendingIds.length>500 && (
          <p className="mt-2 text-xs md-ops-muted">
            Showing expiry checks for the first 500 pending records only; narrow the reporting dates to inspect the rest.
          </p>
        )}
      </div>
    </div>
    <section aria-label="Order review watchlist" className="mt-6 rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-black md-ops-ink">Orders needing review</h3>
        <span className="rounded-full md-ops-paper px-3 py-1 text-xs font-bold text-amber-900">{alerts.length} suggestions</span>
      </div>
      <p className="mt-1 text-xs leading-5 md-ops-text">Read-only watchlist based on recorded order status and timestamps. Payment, kitchen readiness, courier times and refunds need separate verified records.</p>
      {alerts.length?<ul className="mt-4 grid gap-2 sm:grid-cols-2">
        {alerts.map(alert=><li key={alert.orderId} className="rounded-xl border border-amber-200 md-ops-paper p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-bold md-ops-ink">{alert.title}</p>
            <span className="rounded md-ops-soft px-2 py-1 text-[11px] font-bold uppercase md-ops-text">{alert.priority}</span>
          </div>
          <p className="mt-1 text-xs md-ops-muted">Order {orderLabel(alert.orderId)} · {alert.ageMinutes} min since reference time</p>
          <p className="mt-2 text-xs leading-5 md-ops-text">{alert.detail}</p>
          <button type="button" className={secondary+" mt-3 min-h-11"} onClick={()=>{
            setQuery("");
            if(selected!==alert.orderId) selectOrder(alert.orderId);
            requestAnimationFrame(()=>document.getElementById("order-lines-"+alert.orderId)?.focus());
          }}>Inspect order {orderLabel(alert.orderId)}</button>
        </li>)}
      </ul>:<p className="mt-3 text-sm md-ops-muted">No potential exceptions found in these order rows. This is not a payment or fulfilment health certification.</p>}
    </section>
    {!!orders.length && <label className="md-ops-order-search">
      Find an order number
      <input className={field} type="search" value={query} placeholder="Order number" onChange={e=>{setQuery(e.target.value);setSelected("");}} />
    </label>}
    {orders.length>0 && !visibleOrders.length && <p role="status" className={empty}>No matching order in this reporting period.</p>}
    <div className="md-ops-order-history mt-4 overflow-x-auto">
      <table className="min-w-full text-left text-sm">
        <thead><tr className="border-b md-ops-border text-xs uppercase md-ops-muted">
          {["Order","Channel","Fulfilment","Received","Items","Amount","Status","Paid","Details"].map(x=><th key={x} className="whitespace-nowrap px-3 py-3">{x}</th>)}
        </tr></thead>
        <tbody>{visibleOrders.map(row=><Fragment key={row.order_id}><tr className="border-b md-ops-divider">
          <td data-label="Order" className="whitespace-nowrap px-3 py-4 font-bold tabular-nums">{orderLabel(row.order_id)}</td>
          <td data-label="Channel" className="px-3 py-4">{row.source??"—"}</td>
          <td data-label="Fulfilment" className="px-3 py-4">{row.fulfilment}</td>
          <td data-label="Received" className="whitespace-nowrap px-3 py-4">{new Date(row.created_at).toLocaleString("en-GB",{timeZone:"Europe/London"})}</td>
          <td data-label="Items" className="px-3 py-4">{row.item_count}</td>
          <td data-label="Amount" className="whitespace-nowrap px-3 py-4 font-bold">{penceToPounds(row.total_pence)}</td>
          <td data-label="Status" className="px-3 py-4"><Status label={opsCheckoutDisplayStatus(
            row,expiryReady?.expired.has(row.order_id)===true,
          )}/></td>
          <td data-label="Paid" className="px-3 py-4">{row.paid_at?"Recorded paid":"Not recorded"}</td>
          <td data-label="Details" className="px-3 py-4"><button type="button" className={secondary}
            aria-controls={selected===row.order_id?"order-lines-"+row.order_id:undefined}
            aria-expanded={selected===row.order_id}
            onClick={()=>selectOrder(row.order_id)}>{selected===row.order_id?"Close":"View items"}</button></td>
        </tr>
    {detailId===row.order_id&&<tr><td colSpan={9}><aside tabIndex={-1} id={"order-lines-"+row.order_id} className=" rounded-2xl border border-amber-200 bg-amber-50 p-5" aria-label="Selected order lines">
      <h3 className="font-black">Order {orderLabel(selected)} · kitchen items</h3>
      <p className="mt-1 text-xs md-ops-muted">Item names, quantities, modifiers and order-item notes are from the canonical ledger. This view cannot change payment or KDS state.</p>
      {loading?<p className="mt-3 text-sm">Loading order items…</p>
      :error?<ErrorRow error={error}/>:lines.length?<div className="mt-3 space-y-2">
        {lines.map(line=><div key={line.item_id} className="rounded-xl md-ops-paper p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-bold">{line.quantity} × {line.item_name}</p>
            <span className="text-sm font-semibold">{penceToPounds(line.unit_price_pence)} per item</span>
          </div>
          {line.brand_name&&<p className="text-xs md-ops-accent">{line.brand_name}</p>}
          {Array.isArray(line.modifiers)&&line.modifiers.length>0&&
            <p className="mt-1 text-xs md-ops-muted">Options: {line.modifiers.map((m:unknown)=>{
              const entry=m&&typeof m==="object"?m as Record<string,unknown>:null;
              return typeof entry?.["name"]==="string"?entry["name"]:"Selected option";
            }).join(", ")}</p>}
          {line.notes&&<p className="mt-2 rounded-lg bg-amber-50 p-2 text-sm"><b>Kitchen note:</b> {line.notes}</p>}
        </div>)}
      </div>:<p className="mt-3 text-sm md-ops-muted">No item rows returned for this order.</p>}
    </aside></td></tr>}
        </Fragment>)}</tbody>
      </table>
    </div>
    {orders.length===0&&<div className={empty}>No orders are available for this period and kitchen. Sample baskets are not included.</div>}

  </section>;
}

export { OpsRecipePanel } from "./recipe-manager";
export { OpsIngredientPanel } from "./inventory-panel";

export function OpsCostsPanel(props:Common&{
  ingredients:OpsIngredient[];costs:OpsCost[];
  recipeCosts:OpsRecipeCost[];menu:OpsMenuItem[];
}){
  const{tenantId,locationId,can,ingredients,costs,recipeCosts,menu,reload,notice}=props;
  const{busy,error,commit}=useCommit({reload,notice});
  const[ingredientId,setIngredientId]=useState("");
  const[packPrice,setPackPrice]=useState("");
  const[packSize,setPackSize]=useState("1000");
  const[supplier,setSupplier]=useState("");
  const[effectiveOn,setEffectiveOn]=useState(new Date().toISOString().slice(0,10));
  return <div className="space-y-5">
    <section className={card}>
      <h2 className="text-xl font-black">Dish costing and margin estimates</h2>
      <p className="mt-1 text-sm md-ops-muted">The recipe BOM uses the latest recorded supplier price at this location. This is an ingredient-only estimate, not realised COGS, gross profit, VAT, fees, packaging or delivery contribution.</p>
      <div className="mt-4 overflow-x-auto"><table className="min-w-full text-sm">
        <thead className="text-left text-xs uppercase md-ops-muted"><tr>
          {["Dish","Version","Menu price","Est. ingredients","Est. food-cost %","Missing quotes"].map(x=><th key={x} className="whitespace-nowrap px-3 py-3">{x}</th>)}
        </tr></thead>
        <tbody>{recipeCosts.map(row=>{
          const sale=menu.find(i=>i.item_id===row.menu_item_id)?.location_price_pence??null;
          const margin=sale===null?null:estimatedRecipeMargin(sale,row.estimated_cost_pence);
          return <tr key={row.menu_item_id} className="border-t md-ops-divider">
            <td className="px-3 py-3 font-bold">{row.menu_item_name}</td>
            <td className="px-3 py-3">v{row.recipe_version}</td>
            <td className="px-3 py-3">{sale===null?"—":penceToPounds(sale)}</td>
            <td className="px-3 py-3">{row.estimated_cost_pence===null?"Incomplete":penceToPounds(row.estimated_cost_pence)}</td>
            <td className="px-3 py-3">{margin?margin.foodCostPercent.toFixed(1)+"%":"—"}</td>
            <td className="px-3 py-3">{row.missing_ingredient_costs||"—"}</td>
          </tr>;
        })}</tbody>
      </table></div>
      {recipeCosts.length===0&&<div className={empty}>Enter recipes and supplier costs before a margin estimate is available.</div>}
    </section>
    <div className="grid gap-5 xl:grid-cols-[1fr_1fr]">
      <section className={card}>
        <h2 className="text-lg font-black">Supplier cost history</h2>
        <div className="mt-4 max-h-96 space-y-2 overflow-y-auto">
          {costs.map(row=><div key={row.ingredient_id} className="flex items-center justify-between gap-3 rounded-xl border md-ops-border p-3 text-sm">
            <div><p className="font-bold">{row.ingredient_name}</p>
              <p className="text-xs md-ops-muted">{row.supplier||"No supplier"} · {row.effective_on??"No quote"}</p></div>
            <span className="font-bold">{row.cost_per_unit_pence===null?"Missing":row.cost_per_unit_pence+"p/"+row.base_unit}</span>
          </div>)}
        </div>
      </section>
      {can("costs.write")&&<section className={card}>
        <h2 className="text-lg font-black">Record a supplier pack price</h2>
        <p className="mt-1 text-xs md-ops-muted">Enter the net pack price and pack size in grams, millilitres or units. We calculate the price per base unit; historical effective dates are retained.</p>
        <div className="mt-4 space-y-3">
          <Labelled label="Ingredient"><select className={field} value={ingredientId}
            onChange={e=>setIngredientId(e.target.value)}>
            <option value="">Select ingredient…</option>
            {ingredients.map(x=><option key={x.ingredient_id} value={x.ingredient_id}>{x.name} ({x.base_unit})</option>)}
          </select></Labelled>
          <div className="grid gap-3 sm:grid-cols-2">
            <Labelled label="Pack price (£, excluding VAT)"><input value={packPrice}
              inputMode="decimal" className={field} onChange={e=>setPackPrice(e.target.value)}/></Labelled>
            <Labelled label="Pack size (base units)"><input value={packSize}
              inputMode="decimal" className={field} onChange={e=>setPackSize(e.target.value)}/></Labelled>
          </div>
          <Labelled label="Supplier"><input className={field} value={supplier} maxLength={160}
            onChange={e=>setSupplier(e.target.value)}/></Labelled>
          <Labelled label="Effective date"><input type="date" className={field}
            value={effectiveOn} onChange={e=>setEffectiveOn(e.target.value)}/></Labelled>
          <button className={primary} type="button" disabled={busy||!ingredientId}
            onClick={()=>void commit(async()=>{
              const pence=poundsToPence(packPrice);
              const perUnit=pence===null?null:packCostPerBaseUnit(pence,Number(packSize));
              if(perUnit===null)throw new Error("Enter a valid pack price and positive pack size.");
              await opsRpc("mealdeck_ops_record_ingredient_cost",{
                p_tenant:tenantId,p_location:locationId,p_ingredient:ingredientId,
                p_effective:effectiveOn,p_supplier:supplier,p_unit_cost:perUnit,
              });
              setPackPrice("");
            },"Supplier cost quote saved; menu prices and past orders unchanged.")}>Save cost quote</button>
        </div>
        <ErrorRow error={error}/>
      </section>}
    </div>
  </div>;
}

export { OpsFinancePanel } from "./finance-panel";

export function OpsAnalyticsPanel({analytics,brandSales}:{analytics:OpsAnalytics|null;brandSales:OpsBrandSales[]}){
  const points=cleanDailySeries(analytics?.daily);
  const biggest=Math.max(1,...points.map(x=>x.grossPence));
  return <div className="space-y-5">
    <div className="grid gap-3 sm:grid-cols-3">
      <div className={card}><p className="text-sm md-ops-muted">Recorded paid orders</p>
        <p className="mt-2 text-3xl font-black">{analytics?.paidOrders??"—"}</p></div>
      <div className={card}><p className="text-sm md-ops-muted">Recorded paid gross</p>
        <p className="mt-2 text-3xl font-black">{analytics?penceToPounds(analytics.recordedPaidGrossPence):"—"}</p></div>
      <div className={card}><p className="text-sm md-ops-muted">Recorded average order</p>
        <p className="mt-2 text-3xl font-black">{analytics?penceToPounds(recordedAverageOrderPence(analytics.recordedPaidGrossPence,analytics.paidOrders)):"—"}</p></div>
      <div className={card}><p className="text-sm md-ops-muted">Reporting basis</p>
        <p className="mt-2 text-sm font-bold">Recorded payments, by kitchen</p>
        <p className="mt-1 text-xs md-ops-muted">Not independently settled or VAT-adjusted.</p></div>
    </div>
    <section className={card}>
      <h2 className="text-xl font-black">Recorded paid sales by day</h2>
      <p className="mt-1 text-sm md-ops-muted">MealDeck orders with a recorded payment timestamp. No sample sales or estimated refunds.</p>
      {points.length?<div className="mt-6 flex h-56 items-end gap-2 overflow-x-auto border-b md-ops-border pb-2">
        {points.map(p=><div key={p.date} className="flex min-w-7 flex-1 flex-col items-center gap-2"
          title={p.date+": "+penceToPounds(p.grossPence)+" · "+p.orders+" orders"}>
          <div role="img" aria-label={p.date+": "+penceToPounds(p.grossPence)}
            style={{height:Math.max(3,Math.round(p.grossPence/biggest*175))}}
            className="w-full max-w-10 rounded-t-lg md-ops-brand-fill"/>
          <span className="text-[10px] md-ops-muted">{p.date.slice(5)}</span>
        </div>)}
      </div>:<div className={empty}>No recorded paid orders in the selected period.</div>}
    </section>
    <section className={card}>
      <h2 className="text-xl font-black">Multi-brand sales mix</h2>
      <p className="mt-1 text-sm md-ops-muted">Based on recorded paid order items by brand, excluding delivery charges, refunds, settlement fees and taxes.</p>
      {brandSales.length?<div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {brandSales.map(row=><div key={row.brand_id??row.brand_name}
          className="rounded-xl border md-ops-border p-4">
          <p className="text-xs font-black uppercase tracking-wide md-ops-accent">{row.brand_name}</p>
          <p className="mt-2 text-2xl font-black">{penceToPounds(row.recorded_goods_gross_pence)}</p>
          <p className="mt-1 text-sm md-ops-muted">{row.item_count} items · {row.order_count} orders</p>
        </div>)}
      </div>:<p className="mt-4 text-sm md-ops-muted">No paid items from this location in the selected period.</p>}
    </section>
    <section className={card}>
      <h2 className="text-xl font-black">Source-channel breakdown</h2>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(analytics?.channels??[]).map(row=><div key={row.source} className="rounded-xl border md-ops-border p-4">
          <p className="text-xs font-black uppercase tracking-wide md-ops-muted">{row.source}</p>
          <p className="mt-2 text-2xl font-black">{penceToPounds(row.grossPence)}</p>
          <p className="mt-1 text-sm md-ops-muted">{row.orders} recorded paid orders</p>
        </div>)}
      </div>
      {!analytics?.channels.length&&<p className="mt-3 text-sm md-ops-muted">No verified channel totals available.</p>}
    </section>
  </div>;
}

export function OpsTeamPanel(props:Common&{
  staff:OpsStaff[];audit:OpsAudit[];locations:OpsLocation[];
}){
  const{staff,audit,locations,tenantId,locationId,canGlobal,reload,notice}=props;
  const{busy,error,commit}=useCommit({reload,notice});
  const[user,setUser]=useState("");
  const[role,setRole]=useState("viewer");
  const[scope,setScope]=useState("location");
  const[targetLocation,setTargetLocation]=useState(locationId);
  const[enabled,setEnabled]=useState(true);
  const[grants,setGrants]=useState<string[]>([]);
  const[denies,setDenies]=useState<string[]>([]);
  const ownerOrAdmin=canGlobal("staff.manage");
  function toggle(value:string,mode:"grant"|"deny"){
    if(mode==="grant"){
      setGrants(old=>old.includes(value)?old.filter(x=>x!==value):[...old,value]);
      setDenies(old=>old.filter(x=>x!==value));
    }else{
      setDenies(old=>old.includes(value)?old.filter(x=>x!==value):[...old,value]);
      setGrants(old=>old.filter(x=>x!==value));
    }
  }
  return <div className="grid gap-5 xl:grid-cols-[1.2fr_1fr]">
    <section className={card}>
      <div className="flex items-center gap-3"><ShieldCheck className="size-6 md-ops-accent"/>
        <div><h2 className="text-xl font-black">Staff role assignments</h2>
          <p className="text-sm md-ops-muted">Account access is enforced by tenant and kitchen in PostgreSQL, independently of this screen.</p>
        </div></div>
      <div className="mt-5 max-h-[36rem] space-y-2 overflow-y-auto">
        {staff.map(row=><div key={row.access_id} className="rounded-xl border md-ops-border p-4 text-sm">
          <div className="flex flex-wrap justify-between gap-2">
            <p className="font-bold">{row.user_email??row.user_id.slice(0,8)}</p>
            <Status label={row.enabled?row.role:row.role+" · disabled"}/>
          </div>
          <p className="mt-2 text-xs md-ops-muted">Scope: {row.location_id?row.location_id.slice(0,8)+"…":"All tenant locations"}</p>
          {(row.grant_permissions.length>0||row.deny_permissions.length>0)&&
            <p className="mt-1 text-xs md-ops-muted">Extra grants: {row.grant_permissions.length} · Denials: {row.deny_permissions.length}</p>}
          {ownerOrAdmin&&<button type="button" className="mt-2 min-h-10 text-sm font-semibold underline"
            onClick={()=>{setUser(row.user_id);setRole(row.role);setScope(row.location_id?"location":"global");
              setTargetLocation(row.location_id??locationId);
              setEnabled(row.enabled);setGrants(row.grant_permissions);setDenies(row.deny_permissions);}}>
            Edit assignment
          </button>}
        </div>)}
        {staff.length===0&&<div className={empty}>No visible staff assignments for this tenant.</div>}
      </div>
    </section>
    {ownerOrAdmin&&<section className={card}>
      <h2 className="text-lg font-black">Staff and menu change audit</h2>
      <p className="mt-1 text-xs md-ops-muted">Immutable, actor-stamped changes. This history cannot change prices or permissions.</p>
      <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">
        {audit.map(row=><div key={row.event_id} className="rounded-xl border md-ops-border p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="font-bold">{row.action}</p>
            <span className="text-xs md-ops-muted">{new Date(row.created_at).toLocaleString("en-GB")}</span>
          </div>
          <p className="mt-1 text-xs md-ops-muted">Actor {row.actor_id?.slice(0,8)??"system"} · {row.entity_type} · {row.entity_id.slice(0,8)}</p>
          <p className="mt-1 text-xs md-ops-muted">Kitchen: {row.location_id?.slice(0,8)??"All tenant locations"}</p>
        </div>)}
        {!audit.length&&<p className="text-sm md-ops-muted">No changes have been recorded.</p>}
      </div>
    </section>}
    {ownerOrAdmin&&<section className={card}>
      <h2 className="text-xl font-black">Assign or update staff</h2>
      <p className="mt-1 text-sm md-ops-muted">Provision the user in Supabase Auth first. Enter their verified UID; this page cannot create an Auth user or send an invitation. You cannot edit your own access.</p>
      <div className="mt-4 space-y-3">
        <Labelled label="Provisioned staff user UUID"><input className={field} value={user}
          autoComplete="off" onChange={e=>setUser(e.target.value.trim())}/></Labelled>
        <Labelled label="Role"><select className={field} value={role} onChange={e=>setRole(e.target.value)}>
          {["owner","admin","operations","kitchen","menu","finance","analyst","viewer"].map(x=><option key={x} value={x}>{x}</option>)}
        </select></Labelled>
        <Labelled label="Scope"><select className={field} value={scope} onChange={e=>setScope(e.target.value)}>
          <option value="location">Selected kitchen only</option><option value="global">All locations in tenant</option>
        </select></Labelled>
        {scope==="location"&&<Labelled label="Authorised kitchen"><select className={field}
          value={targetLocation} onChange={e=>setTargetLocation(e.target.value)}>
          {locations.map(place=><option key={place.location_id} value={place.location_id}>
            {place.location_name}
          </option>)}
        </select></Labelled>}
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="size-5" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/>
          Assignment enabled
        </label>
        <div><p className="text-sm font-black">Permission overrides</p>
          <p className="mt-1 text-xs md-ops-muted">Role defaults apply first; explicit denials win. Owner/admin assignment remains restricted by the database.</p>
          <div className="mt-3 max-h-64 space-y-1 overflow-y-auto rounded-xl border md-ops-border p-3">
            {OPS_PERMISSIONS.map(permission=><div key={permission} className="grid grid-cols-[1fr_70px_70px] items-center gap-2 py-1 text-xs">
              <span className="font-semibold">{permission}</span>
              <label className="flex items-center gap-1"><input type="checkbox" checked={grants.includes(permission)}
                onChange={()=>toggle(permission,"grant")}/> Grant</label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={denies.includes(permission)}
                onChange={()=>toggle(permission,"deny")}/> Deny</label>
            </div>)}
          </div>
        </div>
        <button type="button" className={primary} disabled={busy||!user}
          onClick={()=>void commit(async()=>{
            if(!/^[0-9a-f-]{36}$/i.test(user))throw new Error("A valid staff Auth UUID is required.");
            await opsRpc("mealdeck_ops_assign_staff",{
              p_tenant:tenantId,p_user:user,
              p_location:scope==="global"?null:targetLocation,
              p_role:role,p_grants:grants,p_denies:denies,p_enabled:enabled,
            });
          },"Staff role assignment saved and restricted by database permissions.")}>
          Save staff access
        </button>
        <ErrorRow error={error}/>
      </div>
    </section>}
  </div>;
}
