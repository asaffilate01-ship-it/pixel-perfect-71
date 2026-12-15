import { useCallback, useEffect, useRef, useState } from "react";
import { opsRpc } from "@/lib/mealdeck-ops-browser";
import {
  MANUAL_COURIER_NAMES, manualCourierActions, manualCourierAccountKey, manualCourierBoardSchema,
  manualCourierClaimSchema, manualCourierFeePence, manualCourierFresh, manualCourierFreshClaim,
  manualCourierReferenceValid, type ManualCourierAction, type ManualCourierBoard, type ManualCourierClaim,
} from "@/lib/mealdeck-manual-courier";

const actionLabels: Record<ManualCourierAction,string> = {
  uncertain:"Record uncertain submission", confirm_booking:"Record original booking", takeover:"Take responsibility for recovery",
  approve_fee:"Review fee exception", handover:"Record physical handover", delivered:"Record delivery evidence",
};
const prompts: Record<ManualCourierAction,string> = {
  uncertain:"I cannot confirm whether the original provider accepted the request. Keep this reservation; do not book again.",
  confirm_booking:"I checked the original dashboard, exact store order reference and actual merchant fee. This is staff evidence, not API verification.",
  takeover:"I checked the original reservation and will recover it. This does not authorise another booking.",
  approve_fee:"I reviewed the actual merchant cost against the current approved ceiling. Do not charge the customer again.",
  handover:"I physically checked the courier, original reference and every sealed bag. The handover has actually happened.",
  delivered:"I checked the original provider's proof that the customer received this order. Delivery actually occurred.",
};
const states = { claimed:"Reserved · original submission only", uncertain:"Uncertain · recover original", staff_recorded:"Booking recorded · staff evidence", handover_recorded:"Physical handover recorded", delivered_recorded:"Delivery evidence recorded" } as const;
const pounds = (p: number) => new Intl.NumberFormat("en-GB",{style:"currency",currency:"GBP"}).format(p/100);

type Props = { tenantId:string; locationId:string; canManage:boolean; manager:boolean;
  candidates: readonly {id:string;label:string}[]; dispatchFresh:boolean;
  onClaimsChanged:(claims:ManualCourierClaim[])=>void; };
export function ManualCourierPanel(props: Props) {
  return <ManualCourierSession key={props.tenantId+":"+props.locationId} {...props} />;
}
function ManualCourierSession({tenantId,locationId,canManage,manager,candidates,dispatchFresh,onClaimsChanged}:Props) {
  const [report,setReport]=useState<ManualCourierBoard|null>(null);
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [now,setNow]=useState(Date.now);
  const [orderId,setOrderId]=useState("");
  const [accountKey,setAccountKey]=useState("");
  const [newClaim,setNewClaim]=useState<string|null>(null);
  const [edit,setEdit]=useState<{orderId:string;version:number;action:ManualCourierAction}|null>(null);
  const [reference,setReference]=useState("");
  const [fee,setFee]=useState("");
  const [confirmed,setConfirmed]=useState(false);
  const alive=useRef(false), lock=useRef(false), boardRef=useRef<ManualCourierBoard|null>(null);
  const scope={p_tenant:tenantId,p_location:locationId};
  const read=useCallback(async()=>{
    const result=manualCourierBoardSchema.parse(await opsRpc<unknown>("mealdeck_ops_manual_courier_board",{p_tenant:tenantId,p_location:locationId}));
    if(!alive.current) return null;
    if(!manualCourierFresh(result,tenantId,locationId,Date.now()) ||
      (boardRef.current && Date.parse(result.checkedAt)<Date.parse(boardRef.current.checkedAt))) throw Error("Unverified courier register");
    // An older or missing row must never make an existing manual reservation available again.
    const previous=new Map(boardRef.current?.claims.map(c=>[c.orderId,c])??[]);
    if(result.claims.some(c=>{const old=previous.get(c.orderId);return old&&(old.claimId!==c.claimId||old.version>c.version);})) throw Error("Courier register regressed");
    boardRef.current=result;setReport(result);setNow(Date.now());onClaimsChanged(result.claims);
    setNewClaim(current=>current&&result.claims.some(c=>c.claimId===current&&c.state==="claimed"&&c.version===1&&c.responsibleForClaim)?current:null);
    return result;
  },[tenantId,locationId,onClaimsChanged]);
  const refresh=useCallback(async()=>{
    if(lock.current)return;lock.current=true;setBusy(true);setNewClaim(null);
    try{await read();if(alive.current)setNotice("");}
    catch{if(alive.current){setReport(null);setNotice("Manual courier register not available. Check independent database installation, staff permissions and MFA. Do not submit a manual booking outside an approved reserved workflow.");}}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  },[read]);
  useEffect(()=>{alive.current=true;void refresh();const timer=window.setInterval(()=>setNow(Date.now()),1000);
    return()=>{alive.current=false;window.clearInterval(timer);};
  },[refresh]);
  const fresh=report!==null&&manualCourierFresh(report,tenantId,locationId,now);
  const available=candidates.filter(o=>!report?.claims.some(c=>c.orderId===o.id));
  const selected=report?.accounts.find(a=>manualCourierAccountKey(a)===accountKey);
  const writable=canManage&&fresh&&!busy;
  function resetEdit(){setEdit(null);setReference("");setFee("");setConfirmed(false);}
  async function reserve(){
    if(lock.current||!writable||!dispatchFresh||report?.limited||!selected||
      !available.some(o=>o.id===orderId)||Date.parse(selected.approvedUntil)<=Date.now())return;
    if(!window.confirm("Reserve one manual courier route for this paid, packed order? Check the original provider dashboard before any submission."))return;
    const claimId=crypto.randomUUID();
    lock.current=true;setBusy(true);setNotice("");setNewClaim(null);resetEdit();
    try{
      const result=manualCourierClaimSchema.parse(await opsRpc<unknown>("mealdeck_ops_manual_courier_claim",{
        ...scope,p_order:orderId,p_claim:claimId,p_provider:selected.provider,p_account:selected.accountRef,
      }));
      if(!alive.current)return;
      const current=await read();if(!current)return;
      const saved=current.claims.find(c=>c.orderId===orderId);
      if(manualCourierFreshClaim(result,saved,orderId,claimId,selected)){
        setNewClaim(claimId);setNotice("New reservation confirmed. Use the exact original store order number in the approved provider dashboard; submit at most once.");
      }else setNotice("Existing or unconfirmed reservation. Recover the original provider job; do not submit a new booking.");
      setOrderId("");setAccountKey("");
    }catch{if(alive.current){setReport(null);setNewClaim(null);setNotice("Reservation outcome not confirmed. Refresh and recover the original order. Do not book or switch courier.");}}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  async function record(){
    const c=report?.claims.find(row=>row.orderId===edit?.orderId);
    if(lock.current||!writable||!edit||!c||c.version!==edit.version||!confirmed||
      !manualCourierActions(c,canManage,manager).includes(edit.action))return;
    const amount=edit.action==="confirm_booking"?manualCourierFeePence(fee):null;
    if((edit.action!=="uncertain"&&!manualCourierReferenceValid(reference))||(edit.action==="confirm_booking"&&amount===null))return;
    lock.current=true;setBusy(true);setNotice("");setNewClaim(null);
    try{
      const result=manualCourierClaimSchema.parse(await opsRpc<unknown>("mealdeck_ops_manual_courier_record",{
        ...scope,p_order:c.orderId,p_claim:c.claimId,p_expected:edit.version,p_action:edit.action,
        p_reference:edit.action==="uncertain"?null:reference,p_fee:amount,p_confirmed:true,
      }));
      if(!alive.current)return;
      if(result.created||result.orderId!==c.orderId||result.claimId!==c.claimId||result.version!==edit.version+1)throw Error("Unverified evidence response");
      const current=await read();if(!current)return;
      const saved=current.claims.find(row=>row.orderId===c.orderId);
      if(!saved||saved.claimId!==c.claimId||saved.version<result.version)throw Error("Unconfirmed evidence readback");
      resetEdit();setNotice("Saved staff evidence confirmed. No new courier booking or payment was created.");
    }catch{if(alive.current){setReport(null);resetEdit();setNotice("Evidence outcome not confirmed. Refresh and check the original reservation before another action.");}}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  return <section className="border-t pt-4 space-y-3" aria-label="Manual external courier reservations">
    <div className="flex flex-wrap justify-between items-start gap-2"><div><h4 className="font-bold md-ops-ink">Manual external courier reservations</h4>
      <p className="text-sm md-ops-muted">Uber Direct, Just Eat Go, Deliveroo Express, Stuart and other approved accounts. No provider API call is made here.</p></div>
      <button type="button" className="md-ops-button md-ops-secondary" disabled={busy} onClick={()=>void refresh()}> {busy?"Checking…":"Refresh manual register"}</button></div>
    {notice&&<p role="status" className="text-sm font-semibold">{notice}</p>}
    {report&&!fresh&&<p role="alert" className="text-sm">Manual register is stale. Refresh before any action.</p>}
    {report?.limited&&<p role="alert" className="text-sm">Register is limited. New reservations are blocked; ask a manager to reconcile the full register.</p>}
    {report&&report.accounts.length===0&&<p className="text-sm">No current approved manual courier accounts. Ask the owner to commission the actual account and fee limit.</p>}
    {report&&canManage&&<fieldset disabled={!writable||!dispatchFresh||report.limited} className="grid gap-3 rounded-xl border p-3 sm:grid-cols-2">
      <legend className="px-1 font-semibold">Reserve one paid and packed order</legend>
      <label className="text-sm">Ready delivery order<select className="md-ops-field mt-1 w-full" value={orderId} onChange={e=>setOrderId(e.target.value)}><option value="">Choose order</option>{available.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
      <label className="text-sm">Approved courier account<select className="md-ops-field mt-1 w-full" value={accountKey} onChange={e=>setAccountKey(e.target.value)}><option value="">Choose account</option>{report.accounts.map(a=><option key={manualCourierAccountKey(a)} value={manualCourierAccountKey(a)}>{MANUAL_COURIER_NAMES[a.provider]} · {a.accountRef} · up to {pounds(a.maxFeePence)}</option>)}</select></label>
      <button type="button" className="md-ops-button md-ops-primary sm:col-span-2" disabled={!selected||!available.some(o=>o.id===orderId)} onClick={()=>void reserve()}>Reserve manual route</button>
    </fieldset>}
    {report?.claims.map(c=><article key={c.claimId} className="rounded-xl border p-3 space-y-2">
      <h5 className="font-bold">Order {c.storeOrderId} · {MANUAL_COURIER_NAMES[c.provider]}</h5>
      <p className="text-sm">{states[c.state]} · Account {c.accountRef} · Approved ceiling {pounds(c.maxFeePence)}</p>
      {newClaim===c.claimId&&fresh?<p role="status" className="text-sm font-semibold">Fresh reservation: use Store Order ID {c.storeOrderId}, review cost and submit once in the approved dashboard. If uncertain, recover the same request.</p>:c.state==="claimed"||c.state==="uncertain"?<p className="text-sm font-semibold">Recover the original dashboard request. No new submission authority from this read.</p>:null}
      {c.staffDeliveryReference&&<p className="break-all text-sm">Original booking {c.staffDeliveryReference} · Fee {pounds(c.staffFeePence??0)}</p>}
      {c.feeReviewRequired&&<p role="alert" className="text-sm font-semibold">Fee review required before handover.</p>}
      <div className="flex flex-wrap gap-2">{manualCourierActions(c,canManage,manager).map(action=><button key={action} type="button" disabled={!writable} className="md-ops-button md-ops-secondary" onClick={()=>{resetEdit();setEdit({orderId:c.orderId,version:c.version,action});}}>{actionLabels[action]}</button>)}</div>
      {edit?.orderId===c.orderId&&edit.version===c.version&&<fieldset disabled={!writable} className="space-y-2 rounded-lg border p-3">
        <legend className="px-1 font-semibold">{actionLabels[edit.action]}</legend>
        {edit.action!=="uncertain"&&<label className="block text-sm">Original booking or evidence reference (no personal data)<input className="md-ops-field mt-1 w-full" maxLength={200} value={reference} onChange={e=>{setReference(e.target.value);setConfirmed(false);}} /></label>}
        {edit.action==="confirm_booking"&&<label className="block text-sm">Actual all-in merchant fee (£)<input className="md-ops-field mt-1 w-full" inputMode="decimal" value={fee} onChange={e=>{setFee(e.target.value);setConfirmed(false);}} /></label>}
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>{prompts[edit.action]}</label>
        <div className="flex gap-2"><button type="button" className="md-ops-button md-ops-primary" disabled={!confirmed||(edit.action!=="uncertain"&&!manualCourierReferenceValid(reference))||(edit.action==="confirm_booking"&&manualCourierFeePence(fee)===null)} onClick={()=>void record()}>Confirm evidence</button><button type="button" className="md-ops-button md-ops-secondary" onClick={resetEdit}>Back</button></div>
      </fieldset>}
    </article>)}
  </section>;
}
