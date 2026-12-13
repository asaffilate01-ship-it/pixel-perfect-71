// Identical source-only pilot contract. No runtime registration, I/O, credentials or live path.
function makeContract() {
  const version = "taxnuvia-finance-draft.v1";
  const sources = ["mealdeck", "dishbee", "zoryn-pay"];
  const units = { sale: "order-gross", refund: "refund-component", fee: "charged-fee", settlement: "merchant-payout" };
  const allowed = { mealdeck: ["sale", "refund"], dishbee: ["sale", "refund"], "zoryn-pay": ["refund", "fee", "settlement"] };
  const fail = (code) => { throw new Error(code); };
  const require = (ok, code) => { if (!ok) fail(code); };
  const exact = (value, keys, code) => {
    require(value !== null && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), code);
  };
  // This pilot deliberately only accepts invented aliases, not actual source identifiers.
  const ref = (v) => typeof v === "string" && /^demo-[A-Za-z0-9][A-Za-z0-9._:-]{0,90}$/.test(v) && v.length <= 96;
  const date = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
    new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
  const stamp = (v) => typeof v === "string" &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?Z$/.test(v) &&
    date(v.slice(0, 10)) && Number.isFinite(Date.parse(v));
  const amount = (v) => Number.isSafeInteger(v) && v > 0 && v <= 100_000_000_000;
  const component = (v) => v === 0 || amount(v);
  const key = (...v) => JSON.stringify(v);
  const london = (v) => {
    require(stamp(v), "invalid_source_timestamp");
    const p = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date(v));
    const get = (t) => p.find(x => x.type === t).value;
    return get("year") + "-" + get("month") + "-" + get("day");
  };
  const scopeKeys = ["tenantRef", "scopeRef", "accountRef"];
  const sameScope = (a, b) => scopeKeys.every(k => a[k] === b[k]);
  const checkScope = (s, source) => {
    exact(s, scopeKeys, "invalid_scope");
    require(ref(s.tenantRef) && ref(s.scopeRef) &&
      (source === "zoryn-pay" ? ref(s.accountRef) : s.accountRef === null), "invalid_scope");
  };
  const validHeader = (source, input, now) => {
    require(sources.includes(source), "invalid_source");
    exact(input, ["mode", "scope", "consent", "mappings", "rows"], "invalid_input");
    require(input.mode === "synthetic", "live_export_disabled");
    checkScope(input.scope, source);
    const c = input.consent;
    exact(c, ["grantRef", "subjectRef", "source", "tenantRef", "scopeRef", "accountRef", "businessRef",
      "currency", "permittedKinds", "from", "to", "issuedAt", "expiresAt", "revokedAt", "purpose"], "invalid_consent");
    require(ref(c.grantRef) && ref(c.subjectRef) && ref(c.businessRef) && c.source === source &&
      sameScope(c, input.scope) && c.currency === "GBP" && c.purpose === version &&
      Array.isArray(c.permittedKinds) && c.permittedKinds.length > 0 &&
      new Set(c.permittedKinds).size === c.permittedKinds.length &&
      c.permittedKinds.every(k => allowed[source].includes(k)) &&
      date(c.from) && date(c.to) && c.from <= c.to &&
      (Date.parse(c.to) - Date.parse(c.from)) / 86400000 <= 93 &&
      stamp(c.issuedAt) && stamp(c.expiresAt) && stamp(now) &&
      Date.parse(c.issuedAt) <= Date.parse(now) && Date.parse(now) < Date.parse(c.expiresAt) &&
      c.revokedAt === null, "consent_not_current_or_out_of_scope");
    require(Array.isArray(input.rows) && input.rows.length > 0 && input.rows.length <= 2000 &&
      Array.isArray(input.mappings) && input.mappings.length > 0 && input.mappings.length <= 2000,
      "invalid_batch_size");
    return c;
  };
  function normalize(source, r, s, now) {
    const recordDate = (timestamp) => {
      const day = london(timestamp);
      require(Date.parse(timestamp) <= Date.parse(now), "future_source_event");
      return day;
    };
    require(r && typeof r === "object", "invalid_source_row");
    // Narrow allowlisted projections of repository evidence, NOT unrestricted DB rows.
    if (source === "zoryn-pay") {
      exact(r, ["type","id","client_id","merchant_account","balance_account","provider","currency",
        "kind","amount_minor","occurred_at","status","evidence","account_role"], "unsupported_provider_evidence");
      require(r.type === "provider_report_line" && r.client_id === s.tenantRef &&
        r.merchant_account === s.scopeRef && r.balance_account === s.accountRef &&
        r.provider === "adyen" && r.currency === "GBP" && ref(r.id), "provider_scope_or_currency");
      // Current main has no such final report reader. This shape is a future SYNTHETIC boundary.
      require(r.status === "final" && r.evidence === "synthetic-final-report" &&
        r.account_role === "mapped-business" && allowed[source].includes(r.kind),
        "unverified_provider_finality");
      require(amount(r.amount_minor), "invalid_pence");
      return [{localEventId:r.id,kind:r.kind,date:recordDate(r.occurred_at),amountPence:r.amount_minor}];
    }
    require(r.tenant_id === s.tenantRef && r.location_id === s.scopeRef &&
      r.currency === "GBP" && ref(r.id), "source_scope_or_currency");
    if (r.type === "order") {
      const fields = ["type","id","tenant_id","location_id","source","currency","total_pence","paid_at","review_hold"];
      exact(r, source === "dishbee" ? [...fields,"payment_status"] : fields, "invalid_order_projection");
      require((source === "mealdeck" ? r.source === "mealdeck" :
        ["epos","mealdeck"].includes(r.source) &&
        ["paid","partially_refunded","refunded"].includes(r.payment_status)) &&
        r.review_hold === false && stamp(r.paid_at), "order_not_exportable");
      require(amount(r.total_pence), "invalid_pence");
      // One original order gross, NOT one row per tender/capture; refunded orders retain gross.
      return [{localEventId:r.id,kind:"sale",date:recordDate(r.paid_at),amountPence:r.total_pence}];
    }
    if (source === "mealdeck" && r.type === "refund_allocation") {
      exact(r, ["type","id","tenant_id","location_id","currency","order_id","order_source",
        "status","amount_pence","created_at"], "invalid_refund_projection");
      require(ref(r.order_id) && r.order_source === "mealdeck" && r.status === "settled",
        "refund_not_final");
      require(amount(r.amount_pence), "invalid_pence");
      // Existing report uses allocation creation date; do not override a conflicting provider date.
      return [{localEventId:r.id,kind:"refund",date:recordDate(r.created_at),amountPence:r.amount_pence}];
    }
    if (source === "dishbee" && r.type === "epos_refund") {
      exact(r, ["type","id","tenant_id","location_id","currency","order_id","order_source",
        "status","amount_pence","metadata"], "invalid_refund_projection");
      require(ref(r.order_id) && r.order_source === "epos" && r.status === "completed", "refund_not_final");
      const m = r.metadata;
      exact(m, ["protocol","cardAmountPence","cashAmountPence","completedAt","providerRefunded","providerOutcome"],
        "invalid_refund_metadata");
      require(m.protocol === "epos-refund-v1" && amount(r.amount_pence) &&
        component(m.cardAmountPence) && component(m.cashAmountPence) &&
        m.cardAmountPence + m.cashAmountPence === r.amount_pence &&
        m.providerRefunded === (m.cardAmountPence > 0) &&
        m.providerOutcome === (m.cardAmountPence > 0 ? "confirmed" : "not_required"),
        "refund_allocations_need_review");
      const d = recordDate(m.completedAt);
      // Export components only. The parent refund is NEVER also exported.
      return [["card",m.cardAmountPence],["cash",m.cashAmountPence]].filter(x=>x[1]>0)
        .map(([t,p]) => ({localEventId:r.id+":"+t,kind:"refund",date:d,amountPence:p}));
    }
    return fail("unsupported_source_evidence");
  }
  function validatePack(p) {
    exact(p, ["version","businessRef","currency","records"], "invalid_pack");
    require(p.version === version && ref(p.businessRef) && p.currency === "GBP" &&
      Array.isArray(p.records) && p.records.length > 0 && p.records.length <= 2000 &&
      JSON.stringify(p).length <= 500000, "invalid_pack");
    const events = new Map(), economics = new Map();
    const totals = {sale:0,refund:0,fee:0,settlement:0};
    let duplicateEvents=0, mirroredEvents=0;
    for (const r of p.records) {
      exact(r, ["source","eventId","economicRef","kind","date","amountPence"], "invalid_record");
      require(sources.includes(r.source) && allowed[r.source].includes(r.kind) &&
        ref(r.eventId) && ref(r.economicRef) && date(r.date) && amount(r.amountPence), "invalid_record");
      const eventKey = key(r.source,r.eventId), economicKey = key(r.kind,r.economicRef);
      const old = events.get(eventKey);
      if (old) {
        require(old.kind === r.kind && old.economicRef === r.economicRef &&
          old.date === r.date && old.amountPence === r.amountPence, "conflicting_source_event");
        duplicateEvents++; continue;
      }
      events.set(eventKey,r);
      const mirror = economics.get(economicKey);
      if (mirror) {
        require(mirror.amountPence === r.amountPence && mirror.date === r.date, "conflicting_economic_event");
        // The same source must not assign a second event to an economic unit even across packs.
        require(![...events.values()].some(x=>x!==r && x.source===r.source && x.kind===r.kind &&
          x.economicRef===r.economicRef), "ambiguous_source_economic_mapping");
        mirroredEvents++; continue;
      }
      economics.set(economicKey,r);
      totals[r.kind] += r.amountPence;
    }
    return {salesPence:totals.sale,refundsPence:totals.refund,netSalesPence:totals.sale-totals.refund,
      feesPence:totals.fee,settlementsPence:totals.settlement,uniqueEconomicRows:economics.size,
      duplicateEvents,mirroredEvents,reviewRequired:true};
  }
  function buildSyntheticDraft(source, input, now) {
    const c = validHeader(source,input,now);
    const byLocal = new Map(), byEvent = new Set(), byEconomic = new Set();
    for (const m of input.mappings) {
      exact(m, ["source","tenantRef","scopeRef","accountRef","businessRef","grantRef","localEventId",
        "eventId","economicRef","kind","unit","date","amountPence","reviewRef"], "invalid_mapping");
      require(m.source===source && sameScope(m,input.scope) && m.businessRef===c.businessRef &&
        m.grantRef===c.grantRef && [m.localEventId,m.eventId,m.economicRef,m.reviewRef].every(ref) &&
        c.permittedKinds.includes(m.kind) && m.unit===units[m.kind] && date(m.date) &&
        m.date>=c.from && m.date<=c.to && amount(m.amountPence), "mapping_scope_or_evidence");
      require(!byLocal.has(m.localEventId) && !byEvent.has(m.eventId) &&
        !byEconomic.has(key(m.kind,m.economicRef)), "ambiguous_mapping");
      byLocal.set(m.localEventId,m); byEvent.add(m.eventId); byEconomic.add(key(m.kind,m.economicRef));
    }
    const records=[], used=new Set();
    for (const r of input.rows) {
      for (const event of normalize(source,r,input.scope,now)) {
        const m=byLocal.get(event.localEventId);
        require(m && m.kind===event.kind && m.date===event.date && m.amountPence===event.amountPence,
          "missing_or_conflicting_mapping");
        used.add(m.localEventId);
        records.push({source,eventId:m.eventId,economicRef:m.economicRef,kind:event.kind,
          date:event.date,amountPence:event.amountPence});
        require(records.length<=2000,"invalid_batch_size");
      }
    }
    require(used.size===byLocal.size,"unused_mapping");
    const pack={version,businessRef:c.businessRef,currency:"GBP",records};
    validatePack(pack);
    return pack;
  }
  function combineSyntheticDrafts(packs) {
    require(Array.isArray(packs)&&packs.length>0&&packs.length<=20,"invalid_pack_count");
    for (const p of packs) validatePack(p);
    require(packs.every(p=>p.businessRef===packs[0].businessRef),"cross_business_pack");
    const result={version,businessRef:packs[0].businessRef,currency:"GBP",records:packs.flatMap(p=>p.records)};
    validatePack(result);
    return result;
  }
  return Object.freeze({version,enabled:false,buildSyntheticDraft,combineSyntheticDrafts,validatePack});
}
export const contract = makeContract();
