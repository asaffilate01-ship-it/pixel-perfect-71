import test from 'node:test';
import { readFileSync } from 'node:fs';
import { contract } from './contract.mjs';
import { fixtures } from './fixtures.mjs';
import { source, enabled, buildDraft } from './exporter.mjs';
function registerTests(test, contract, fixtures, exporterSource, exportedBuild, exportedEnabled) {
  const {now,mealdeck,dishbee,zoryn,split,combined}=fixtures;
  const clone=x=>JSON.parse(JSON.stringify(x));
  const build=(s,i)=>contract.buildSyntheticDraft(s,i,now);
  const check=(ok,msg="assertion failed")=>{if(!ok)throw Error(msg);};
  const eq=(a,b)=>check(JSON.stringify(a)===JSON.stringify(b),"expected "+JSON.stringify(b)+"; got "+JSON.stringify(a));
  const rejects=(fn,code)=>{try{fn();}catch(e){check(e.message===code,"expected "+code+"; got "+e.message);return;}throw Error("expected rejection "+code);};
  const mutate=(v,f)=>{const x=clone(v);f(x);return x;};
  test("source-specific entrypoint is synthetic and disabled",()=>{
    eq(contract.enabled,false); eq(exportedEnabled,false);
    const i=exporterSource==="mealdeck"?mealdeck:exporterSource==="dishbee"?dishbee:zoryn;
    eq(exportedBuild(i,now),build(exporterSource,i));
  });
  test("combined receiver-compatible fixture counts mirrored order and partial refunds once",()=>{
    eq(contract.validatePack(combined),{salesPence:10000,refundsPence:1000,netSalesPence:9000,
      feesPence:200,settlementsPence:8800,uniqueEconomicRows:5,duplicateEvents:0,mirroredEvents:3,reviewRequired:true});
    eq(Object.keys(combined),["version","businessRef","currency","records"]);
    check(combined.records.every(r=>Object.keys(r).length===6));
  });
  test("exact payout and sale replay are deduplicated, provenance preserved",()=>{
    const p=clone(combined);p.records.push(p.records[0],p.records.at(-1));
    const t=contract.validatePack(p);eq(t.duplicateEvents,2);eq(t.salesPence,10000);eq(t.settlementsPence,8800);
    eq(p.records.length,10);
  });
  test("same source event with changed amount fails",()=>{
    const p=clone(combined);p.records.push({...p.records[0],amountPence:9999});
    rejects(()=>contract.validatePack(p),"conflicting_source_event");
  });
  test("cross-source mirror with changed date or amount fails",()=>{
    for(const k of ["date","amountPence"]){
      const p=clone(combined);p.records.find(r=>r.source==="dishbee")[k]=k==="date"?"2026-12-02":9999;
      rejects(()=>contract.validatePack(p),"conflicting_economic_event");
    }
  });
  test("cross-business packs fail",()=>{
    const p=build("dishbee",dishbee);p.businessRef="demo-another-business";
    rejects(()=>contract.combineSyntheticDrafts([combined,p]),"cross_business_pack");
  });
  test("missing, unused and duplicate mapping fail",()=>{
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.mappings.pop())),"missing_or_conflicting_mapping");
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.rows.pop())),"unused_mapping");
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.mappings.push(x.mappings[0]))),"ambiguous_mapping");
  });
  test("different local IDs cannot alias the same economic event in a source",()=>{
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.mappings[2].economicRef=x.mappings[1].economicRef)),"ambiguous_mapping");
    const p=clone(combined);p.records.push({...p.records[0],eventId:"demo-second-sale"});
    rejects(()=>contract.validatePack(p),"ambiguous_source_economic_mapping");
  });
  test("no amount/date guessing; mapping evidence must match source",()=>{
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.mappings[0].amountPence=9999)),"missing_or_conflicting_mapping");
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.mappings[0].date="2026-12-02")),"missing_or_conflicting_mapping");
  });
  test("consent expiry, revocation, permissions, wrong grant and scope fail",()=>{
    for(const f of [x=>x.consent.expiresAt=now,x=>x.consent.revokedAt=now,
      x=>x.consent.permittedKinds=["sale"],x=>x.consent.scopeRef="demo-other-location",
      x=>x.consent.issuedAt="2026-12-14T00:00:00Z"]){
      const p=mutate(mealdeck,f);
      const expected=p.consent.permittedKinds.length===1?"mapping_scope_or_evidence":"consent_not_current_or_out_of_scope";
      rejects(()=>build("mealdeck",p),expected);
    }
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.mappings[0].grantRef="demo-wrong-grant")),"mapping_scope_or_evidence");
  });
  test("cross-tenant and cross-location source evidence fail",()=>{
    for(const k of ["tenant_id","location_id","currency"])
      rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.rows[0][k]="OTHER")),"source_scope_or_currency");
    for(const k of ["client_id","merchant_account","balance_account","currency"])
      rejects(()=>build("zoryn-pay",mutate(zoryn,x=>x.rows[0][k]="OTHER")),"provider_scope_or_currency");
  });
  test("live mode, real identifiers, PII and arbitrary fields fail",()=>{
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.mode="live")),"live_export_disabled");
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.rows[0].id="not-a-demo-id")),"source_scope_or_currency");
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.rows[0].customerName="synthetic-name")),"invalid_order_projection");
  });
  test("pending, held or unconfirmed records are not sales or refunds",()=>{
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.rows[0].paid_at=null)),"order_not_exportable");
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.rows[0].review_hold=true)),"order_not_exportable");
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.rows[1].status="requested")),"refund_not_final");
    rejects(()=>build("dishbee",mutate(dishbee,x=>x.rows[0].payment_status="pending")),"order_not_exportable");
  });
  test("Dishbee statement or unrelated marketplace order cannot become revenue or payout",()=>{
    rejects(()=>build("dishbee",mutate(dishbee,x=>x.rows[0].type="hive_statement")),"unsupported_source_evidence");
    rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.rows[0].source="uber_eats")),"order_not_exportable");
  });
  test("Zoryn authorisation, allocation match, and sandbox receipt are not final reports",()=>{
    for(const status of ["authorised","allocation_matched","quarantined"])
      rejects(()=>build("zoryn-pay",mutate(zoryn,x=>x.rows[0].status=status)),"unverified_provider_finality");
    rejects(()=>build("zoryn-pay",mutate(zoryn,x=>x.rows[0].kind="sale")),"unverified_provider_finality");
    rejects(()=>build("zoryn-pay",mutate(zoryn,x=>x.rows[0].evidence="sandbox-receipt")),"unverified_provider_finality");
    rejects(()=>build("zoryn-pay",mutate(zoryn,x=>x.rows[2].account_role="platform")),"unverified_provider_finality");
  });
  test("split EPOS refund emits only cash/card components; no parent duplication",()=>{
    const p=build("dishbee",split);eq(p.records.length,2);eq(p.records.map(r=>r.amountPence),[600,400]);
    eq(contract.validatePack(p).refundsPence,1000);
    rejects(()=>build("dishbee",mutate(split,x=>x.rows[0].metadata.cashAmountPence=500)),"refund_allocations_need_review");
    rejects(()=>build("dishbee",mutate(split,x=>x.rows[0].metadata.providerRefunded=false)),"refund_allocations_need_review");
  });
  test("zero, fractional, negative, unsafe and non-GBP amounts fail",()=>{
    for(const a of [0,-1,1.5,100000000001,Number.MAX_SAFE_INTEGER])
      rejects(()=>build("mealdeck",mutate(mealdeck,x=>x.rows[0].total_pence=a)),"invalid_pence");
  });
  test("UK DST date normalization and invalid dates",()=>{
    const p=mutate(mealdeck,x=>{
      x.rows=[x.rows[0]];x.mappings=[x.mappings[0]];
      x.rows[0].paid_at="2026-06-01T23:30:00Z";x.mappings[0].date="2026-06-02";
      x.consent.from="2026-06-01";x.consent.to="2026-06-02";
    });
    eq(build("mealdeck",p).records[0].date,"2026-06-02");
    rejects(()=>build("mealdeck",mutate(p,x=>x.rows[0].paid_at="2026-06-31T12:00:00Z")),"order_not_exportable");
  });
  test("distinct refunds with identical amounts and dates stay distinct",()=>{
    const p=mutate(mealdeck,x=>{x.rows[2].amount_pence=600;x.mappings[2].amountPence=600;});
    eq(contract.validatePack(build("mealdeck",p)).refundsPence,1200);
  });
  test("settlement input replay counts once and distinct payout aliases conflict",()=>{
    const p=mutate(zoryn,x=>x.rows.push(x.rows.at(-1)));
    eq(contract.validatePack(build("zoryn-pay",p)).settlementsPence,8800);
    eq(contract.validatePack(build("zoryn-pay",p)).duplicateEvents,1);
    const q=mutate(zoryn,x=>{
      x.rows.push({...x.rows.at(-1),id:"demo-payout-second-alias"});
      x.mappings.push({...x.mappings.at(-1),localEventId:"demo-payout-second-alias",eventId:"demo-zoryn-pay-other-payout"});
    });
    rejects(()=>build("zoryn-pay",q),"ambiguous_mapping");
  });
  test("future source facts cannot be represented as already final",()=>{
    const p=mutate(mealdeck,x=>{
      x.rows=[x.rows[0]];x.mappings=[x.mappings[0]];
      x.rows[0].paid_at="2026-12-13T08:00:00Z";x.mappings[0].date="2026-12-13";
      x.consent.to="2026-12-13";
    });
    rejects(()=>build("mealdeck",p),"future_source_event");
  });
  test("unknown kinds, dates and envelope fields fail receiver bounds",()=>{
    rejects(()=>contract.validatePack({...combined,consent:"demo"}),"invalid_pack");
    rejects(()=>contract.validatePack(mutate(combined,x=>x.records[0].date="2026-02-31")),"invalid_record");
    rejects(()=>contract.validatePack({...combined,records:Array(2001).fill(combined.records[0])}),"invalid_pack");
  });
  test("settlement cannot be re-labelled as a sale, including same reference",()=>{
    const p=clone(combined);p.records.at(-1).kind="sale";
    rejects(()=>contract.validatePack(p),"invalid_record");
  });
}
registerTests(test, contract, fixtures, source, buildDraft, enabled);
test('checked-in JSON fixture matches generated receiver payload', () => { const saved = JSON.parse(readFileSync(new URL('./combined.synthetic.json', import.meta.url), 'utf8')); if (JSON.stringify(saved) !== JSON.stringify(fixtures.combined)) throw Error('fixture drift'); });
