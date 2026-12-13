import { contract } from './contract.mjs';
function makeFixtures(contract) {
  const now="2026-12-13T07:00:00Z";
  const scope=(source)=>({tenantRef:"demo-"+source+"-tenant",scopeRef:"demo-"+source+"-scope",
    accountRef:source==="zoryn-pay"?"demo-adyen-balance":null});
  function input(source, rows, mapSpecs) {
    const s=scope(source);
    const consent={grantRef:"demo-"+source+"-grant",subjectRef:"demo-owner",source,...s,
      businessRef:"demo-business",currency:"GBP",permittedKinds:source==="zoryn-pay"?
        ["refund","fee","settlement"]:["sale","refund"],from:"2026-12-01",to:"2026-12-12",
      issuedAt:"2026-11-30T00:00:00Z",expiresAt:"2026-12-31T00:00:00Z",revokedAt:null,
      purpose:contract.version};
    const units={sale:"order-gross",refund:"refund-component",fee:"charged-fee",settlement:"merchant-payout"};
    return {mode:"synthetic",scope:s,consent,rows,mappings:mapSpecs.map(([localEventId,kind,economicRef,date,amountPence])=>({
      source,...s,businessRef:consent.businessRef,grantRef:consent.grantRef,localEventId,
      eventId:"demo-"+source+"-"+localEventId.slice(5),economicRef,kind,unit:units[kind],date,amountPence,
      reviewRef:"demo-review-"+source}))};
  }
  const location=(source)=>({tenant_id:scope(source).tenantRef,location_id:scope(source).scopeRef,currency:"GBP"});
  const order=(source,id,amount=10000)=>({type:"order",id,...location(source),source:"mealdeck",total_pence:amount,
    paid_at:"2026-12-01T12:00:00Z",review_hold:false,...(source==="dishbee"?{payment_status:"partially_refunded"}:{})});
  const refund=(id,amount,day)=>({type:"refund_allocation",id,...location("mealdeck"),order_id:"demo-original-order",
    order_source:"mealdeck",status:"settled",amount_pence:amount,created_at:day+"T14:00:00Z"});
  const provider=(id,kind,amount,day)=>({type:"provider_report_line",id,client_id:scope("zoryn-pay").tenantRef,
    merchant_account:scope("zoryn-pay").scopeRef,balance_account:scope("zoryn-pay").accountRef,
    provider:"adyen",currency:"GBP",kind,amount_minor:amount,occurred_at:day+"T14:00:00Z",
    status:"final",evidence:"synthetic-final-report",account_role:"mapped-business"});
  const mealdeck=input("mealdeck",[order("mealdeck","demo-original-order"),
    refund("demo-allocation-1",600,"2026-12-02"),refund("demo-allocation-2",400,"2026-12-02")],
    [["demo-original-order","sale","demo-shared-order","2026-12-01",10000],
     ["demo-allocation-1","refund","demo-shared-refund-1","2026-12-02",600],
     ["demo-allocation-2","refund","demo-shared-refund-2","2026-12-02",400]]);
  const dishbee=input("dishbee",[order("dishbee","demo-pos-mirror")],
    [["demo-pos-mirror","sale","demo-shared-order","2026-12-01",10000]]);
  const zoryn=input("zoryn-pay",[provider("demo-psp-refund-1","refund",600,"2026-12-02"),
    provider("demo-psp-refund-2","refund",400,"2026-12-02"),
    provider("demo-provider-fee","fee",200,"2026-12-02"),
    provider("demo-payout-1","settlement",8800,"2026-12-03")],
    [["demo-psp-refund-1","refund","demo-shared-refund-1","2026-12-02",600],
     ["demo-psp-refund-2","refund","demo-shared-refund-2","2026-12-02",400],
     ["demo-provider-fee","fee","demo-fee-1","2026-12-02",200],
     ["demo-payout-1","settlement","demo-settlement-1","2026-12-03",8800]]);
  const split=input("dishbee",[{type:"epos_refund",id:"demo-epos-refund",...location("dishbee"),order_id:"demo-epos-order",
    order_source:"epos",status:"completed",amount_pence:1000,metadata:{protocol:"epos-refund-v1",cardAmountPence:600,
      cashAmountPence:400,completedAt:"2026-12-02T12:00:00Z",providerRefunded:true,providerOutcome:"confirmed"}}],
    [["demo-epos-refund:card","refund","demo-epos-card-refund","2026-12-02",600],
     ["demo-epos-refund:cash","refund","demo-epos-cash-refund","2026-12-02",400]]);
  const drafts=[["mealdeck",mealdeck],["dishbee",dishbee],["zoryn-pay",zoryn]];
  const combined=contract.combineSyntheticDrafts(drafts.map(([s,i])=>contract.buildSyntheticDraft(s,i,now)));
  return {now,mealdeck,dishbee,zoryn,split,combined};
}
export const fixtures = makeFixtures(contract);
