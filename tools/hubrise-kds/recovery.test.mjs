// Synthetic fixtures only. No network, credentials or real orders.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {marketSettings,marketplaceTicket,sourceOrder,ingest,recover,historical,marketAction,approvals,RECOVERY_BATCH} from './market.mjs';
import {configurationHealth,queueHealth} from './health.mjs';
import {grantSettings} from './production-grant.mjs';
import {alertIds,printDecision} from './kitchen-view.mjs';

const approved=(()=>{
  // Derive the approval value from the module's own behaviour rather than repeating it here.
  for(const value of ['signed-off','approved','enabled','true'])
    if(approvals({MEALDECK_LUTON_MARKETPLACE_APPROVAL:value}).approval)return value;
  throw Error('approval value unknown');
})();
const now=Date.parse('2026-12-21T18:00:00Z');
const iso=offset=>new Date(now+offset).toISOString();
const env={MEALDECK_LUTON_MARKETPLACE_APPROVAL:approved,HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-0',
  HUBRISE_PRODUCTION_CLIENT_SECRET:'fixture-secret',HUBRISE_LUTON_PRODUCTION_TOKEN:'fixture-token',
  MEALDECK_UBER_EATS_BRIDGE_CLIENT:'UberFixture',MEALDECK_UBER_EATS_COURIER_REF:'UE-COURIER',
  MEALDECK_UBER_EATS_COLLECTION_REF:'UE-COLLECT'};
const cfg=marketSettings(env);
const order=(id,extra={})=>({id,location_id:'175yq-0',created_by:'UberFixture',status:'new',service_type:'delivery',
  service_type_ref:'UE-COURIER',created_at:iso(-600000),expected_time:iso(1200000),total:'12.00 GBP',ref:'UE-'+id,
  collection_code:'C'+id,customer:{first_name:'Sam',last_name:'Patel',phone:'private'},
  items:[{product_name:'Burger',quantity:'1'}],...extra});

// In-memory stand-in for the queue RPC with the same dedupe and terminal rules.
function queue(initial=[]) {
  const tickets=new Map(initial.map(t=>[t.id,t])), events=new Set(), log=[];
  const closed=s=>['cancelled','rejected','completed','delivery_failed'].includes(s);
  return {tickets,events,log,
    list:async op=>{assert.equal(op,'list');return [...tickets.values()]},
    record:async(op,arg)=>{
      assert.equal(op,'record');log.push(arg.event);
      if(events.has(arg.event))return false;
      events.add(arg.event);
      const prev=tickets.get(arg.ticket.id);
      if(prev&&closed(prev.status)&&!closed(arg.ticket.status))return false;
      tickets.set(arg.ticket.id,arg.ticket);return true;
    }};
}
// Provider stand-in. Fails the test on anything other than a GET.
function provider(orders,pageSize=100) {
  const calls=[];
  return {calls,transport:async(url,init)=>{
    assert.equal(init.method,'GET','recovery must never write to the provider');
    assert.equal(init.redirect,'manual');
    assert.equal(init.headers['X-Access-Token'],'fixture-token');
    const u=new URL(url);calls.push(u.pathname+u.search);
    assert.ok(u.pathname.startsWith('/v1/locations/175yq-0/orders'));
    const single=u.pathname.split('/orders/')[1];
    if(single){const row=orders.find(o=>o.id===single);return row?Response.json(row):new Response(null,{status:404})}
    assert.equal(u.searchParams.get('after'),iso(-86400000));
    const rows=orders.filter(o=>o.created_by===u.searchParams.get('created_by'));
    const start=Number(u.searchParams.get('cursor')??0), page=rows.slice(start,start+pageSize);
    return Response.json(page,start+pageSize<rows.length?{headers:{'X-Cursor-Next':String(start+pageSize)}}:{});
  }};
}

test('Uber Eats collection is admitted only through its own exact configured ref',()=>{
  const collection=marketplaceTicket(order('c1',{service_type:'collection',service_type_ref:'UE-COLLECT'}),cfg);
  assert.equal(collection.fulfilment,'collection');
  assert.equal(collection.courierManaged,false);
  assert.equal(collection.carrier,'');
  assert.equal(collection.collection,'Cc1');
  assert.equal(marketplaceTicket(order('d1'),cfg).carrier,'Uber Eats courier');
  // Courier ref on a collection order, collection ref on a delivery, and a near-miss ref all fail closed.
  for(const wrong of [{service_type:'collection'},{service_type_ref:'UE-COLLECT'},{service_type_ref:'ue-courier'},
    {service_type_ref:null},{service_type:'eat_in',service_type_ref:'UE-COURIER'}])
    assert.equal(marketplaceTicket(order('x',wrong),cfg),null);
  assert.equal(marketSettings({...env,MEALDECK_UBER_EATS_COLLECTION_REF:'UE-COURIER'}),null);
  // Collection is not extended to other marketplaces by this change.
  const other=marketSettings({...env,MEALDECK_JUST_EAT_BRIDGE_CLIENT:'FlytFixture',MEALDECK_JUST_EAT_COURIER_REF:'JE',MEALDECK_JUST_EAT_COLLECTION_REF:'JE-C'});
  assert.equal(marketplaceTicket(order('j',{created_by:'FlytFixture',service_type:'collection',service_type_ref:'JE-C'}),other),null);
});

test('ambiguous orders become a visible diagnostic without order content',()=>{
  const cases=[[{service_type_ref:'RESTAURANT'},'service_ref_unmatched'],[{service_type:'eat_in'},'service_type_unsupported'],
    [{service_type:undefined},'service_type_unsupported']];
  for(const [extra,reason] of cases){
    const d=sourceOrder(order('q',extra),cfg);
    assert.equal(d.diagnostic,reason);
    assert.deepEqual([d.items,d.totals,d.readOnly],[[],[],true]);
    assert.equal(d.ref,'UE-q');
    assert.doesNotMatch(JSON.stringify(d),/Sam|Patel|Burger|12\.00|private/);
  }
  const noCollection=marketSettings({...env,MEALDECK_UBER_EATS_COLLECTION_REF:undefined});
  // With no collection ref configured, only a null ref is a collection; any stated ref is unmatched.
  assert.equal(sourceOrder(order('q',{service_type:'collection',service_type_ref:'UE-COLLECT'}),noCollection).diagnostic,'service_ref_unmatched');
  assert.equal(sourceOrder(order('q',{created_by:'Someone Else'}),cfg),null);
  assert.equal(sourceOrder(order('q',{location_id:'175yq-1'}),cfg),null);
  assert.equal(sourceOrder(order('q',{status:'mystery'}),cfg),null);
});

test('signed collection callback is stored once, duplicates and writes excluded',async()=>{
  const row=order('c2',{service_type:'collection',service_type_ref:'UE-COLLECT'});
  const raw=JSON.stringify({resource_type:'order',event_type:'create',id:'evt-1',order_id:'c2',location_id:'175yq-0',created_at:new Date().toISOString()});
  const request=()=>new Request('https://example.org',{method:'POST',body:raw,
    headers:{'X-HubRise-Hmac-SHA256':createHmac('sha256',cfg.secret).update(raw).digest('hex')}});
  const q=queue();
  const transport=async(_,init)=>{assert.equal(init.method,'GET');return Response.json(row)};
  // Even with writes approved, a collection order is never acknowledged or accepted by this app.
  for(const settings of [cfg,{...cfg,write:true,autoAccept:true}]){
    assert.equal((await ingest(request(),settings,q.record,transport)).status,200);
  }
  assert.deepEqual(q.log,['evt-1','evt-1']);
  assert.equal(q.tickets.size,1);
  assert.equal(q.tickets.get('c2').via,'callback');
  assert.equal(q.tickets.get('c2').fulfilment,'collection');
});

test('recovery adds only missed open orders, once, and never writes to the provider',async()=>{
  const orders=[order('fresh'),order('known'),order('gone',{status:'completed'}),
    order('coll',{service_type:'collection',service_type_ref:'UE-COLLECT'}),
    order('odd',{service_type_ref:'RESTAURANT'}),order('other',{created_by:'Someone Else'}),
    order('late',{created_at:iso(-6*3600000),expected_time:iso(-5*3600000)})];
  const q=queue([{...marketplaceTicket(orders[1],cfg)}]);
  const p=provider(orders);
  const first=await recover(cfg,q,p.transport,now);
  assert.equal(first.status,200);
  assert.deepEqual(first.body,{ok:true,checked:6,recorded:4,historical:1,diagnostics:1,closedSkipped:1,reopenedIgnored:0,incomplete:false});
  assert.deepEqual([...q.tickets.keys()].sort(),['coll','fresh','known','late','odd']);
  assert.equal(q.tickets.get('fresh').recovered,true);
  assert.equal(q.tickets.get('fresh').via,'recovery');
  assert.equal(q.tickets.get('fresh').historical,undefined);
  assert.equal(q.tickets.get('late').historical,true);
  assert.equal(q.tickets.get('odd').diagnostic,'service_ref_unmatched');
  assert.equal(q.tickets.has('gone'),false,'a closed order with no ticket is never created');
  assert.equal(q.tickets.has('other'),false);
  // A second sweep, or a second screen, changes nothing and records nothing.
  const before=q.log.length;
  const second=await recover(cfg,q,p.transport,now);
  assert.equal(second.body.recorded,0);
  assert.equal(q.log.length,before);
  // Even if the local comparison were stale, the event ID still dedupes.
  const stale={...q,list:async()=>[]};
  // Only the one ticket that was never recorded through an event is written; the four recovered ones are not repeated.
  assert.equal((await recover(cfg,stale,p.transport,now)).body.recorded,1);
  assert.equal(q.log.filter(e=>e==='recovery-fresh-new').length,2);
  assert.equal(q.events.size,5);
  // Only verified sources are queried.
  assert.ok(p.calls.every(c=>!c.includes('Someone')));
});

test('recovery delivers a missed cancellation and never reopens a closed ticket',async()=>{
  const accepted=marketplaceTicket(order('stop',{status:'accepted'}),cfg);
  const cancelled=marketplaceTicket(order('done',{status:'cancelled'}),cfg);
  const q=queue([accepted,cancelled]);
  const p=provider([order('stop',{status:'cancelled'}),order('done',{status:'in_preparation'})]);
  const result=await recover(cfg,q,p.transport,now);
  assert.equal(result.body.recorded,1);
  assert.equal(result.body.reopenedIgnored,1);
  assert.equal(q.tickets.get('stop').status,'cancelled');
  assert.equal(q.tickets.get('done').status,'cancelled');
  assert.deepEqual(q.log,['recovery-stop-cancelled']);
});

test('recovery fails closed on provider errors, foreign rows and oversized backlogs',async()=>{
  const q=queue();
  for(const transport of [async()=>new Response(null,{status:500}),async()=>{throw Error('offline')},
    async()=>Response.json({not:'a list'}),async()=>new Response(null,{status:302})]){
    assert.equal((await recover(cfg,q,transport,now)).status,502);
  }
  assert.equal(q.log.length,0);
  assert.equal((await recover(cfg,{...q,list:async()=>null},assert.fail,now)).status,503);
  assert.equal((await recover(null,q,assert.fail,now)).status,503);
  assert.equal((await recover({...cfg,loadToken:async()=>null},q,assert.fail,now)).status,503);
  // A list row that claims the source but belongs elsewhere on a fresh read is not stored.
  const lying=async(url)=>new URL(url).pathname.endsWith('/orders')
    ?Response.json([order('swap')]):Response.json(order('swap',{created_by:'Someone Else'}));
  const swapped=await recover(cfg,q,lying,now);
  assert.equal(swapped.body.recorded,0);
  assert.equal(swapped.body.incomplete,true);
  // More missed orders than one sweep handles are reported as incomplete, then finished by the next sweep.
  const many=Array.from({length:RECOVERY_BATCH+3},(_,i)=>order('m'+i,{created_at:iso(-600000+i*1000)}));
  const p=provider(many,5);
  const part=await recover(cfg,q,p.transport,now);
  assert.deepEqual([part.body.recorded,part.body.incomplete],[RECOVERY_BATCH,true]);
  const rest=await recover(cfg,q,p.transport,now);
  assert.deepEqual([rest.body.recorded,rest.body.incomplete],[3,false]);
  assert.equal(q.tickets.size,RECOVERY_BATCH+3);
});

test('older open orders are classified without guessing',()=>{
  const t=(created,due)=>({created:iso(created),due:due===undefined?'':iso(due)});
  assert.equal(historical(t(-10*60000,20*60000),now),false);
  assert.equal(historical(t(-5*3600000,20*60000),now),false,'a scheduled order due soon is current');
  assert.equal(historical(t(-10*60000,-46*60000),now),true);
  assert.equal(historical(t(-89*60000),now),false);
  assert.equal(historical(t(-91*60000),now),true);
  assert.equal(historical({created:'unknown',due:''},now),true);
});

test('status writes and auto-accept stay off unless separately approved',async()=>{
  assert.deepEqual([cfg.write,cfg.autoAccept,cfg.deliverooWrite],[false,false,false]);
  const ticket=marketplaceTicket(order('w'),cfg);
  const listed=await marketAction({action:'market_list'},cfg,async()=>[ticket]);
  assert.deepEqual(listed.body.orders[0].steps,[]);
  assert.equal(listed.body.write,false);
  assert.equal((await marketAction({action:'market_update',id:'w',from:'new',to:'accepted'},cfg,assert.fail,assert.fail)).status,409);
  const managed={MEALDECK_HUBRISE_MANAGED_CONNECTION:'enabled',HUBRISE_PRODUCTION_CLIENT_ID:'prod',HUBRISE_PRODUCTION_CLIENT_SECRET:'s',
    HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-0'};
  assert.equal(grantSettings(managed).scope,'location[orders.read]');
  // The grant stays read-only even if a write flag is ever set by mistake.
  assert.equal(grantSettings({...managed,MEALDECK_LUTON_MARKETPLACE_WRITES:approved}).scope,'location[orders.read]');
});

test('owner health names missing settings and never returns a value',()=>{
  const empty=configurationHealth({HUBRISE_DEV_CLIENT_ID:'dev-id',HUBRISE_DEV_CLIENT_SECRET:'dev-secret'});
  assert.equal(empty.reading,false);
  assert.deepEqual(empty.gaps.map(g=>g.name),['HUBRISE_LUTON_PRODUCTION_LOCATION','HUBRISE_PRODUCTION_CLIENT_ID',
    'HUBRISE_PRODUCTION_CLIENT_SECRET','MEALDECK_HUBRISE_MANAGED_CONNECTION','MEALDECK_HUBRISE_PRODUCTION_ADMIN_ID',
    'MEALDECK_LUTON_MARKETPLACE_APPROVAL','MEALDECK_UBER_EATS_BRIDGE_CLIENT']);
  assert.equal(empty.notes.length,2);
  const full={HUBRISE_DEV_CLIENT_ID:'dev-id',HUBRISE_DEV_CLIENT_SECRET:'dev-secret',HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-0',
    HUBRISE_PRODUCTION_CLIENT_ID:'prod-id-VALUE',HUBRISE_PRODUCTION_CLIENT_SECRET:'prod-secret-VALUE',MEALDECK_HUBRISE_MANAGED_CONNECTION:'enabled',
    MEALDECK_HUBRISE_PRODUCTION_ADMIN_ID:'20000000-0000-4000-8000-000000000001',MEALDECK_LUTON_MARKETPLACE_APPROVAL:approved,
    MEALDECK_UBER_EATS_BRIDGE_CLIENT:'Client-VALUE',MEALDECK_UBER_EATS_COURIER_REF:'Ref-VALUE',MEALDECK_UBER_EATS_COLLECTION_REF:'Coll-VALUE'};
  const ready=configurationHealth(full);
  assert.deepEqual([ready.gaps,ready.warnings,ready.reading,ready.managed,ready.scope],[[],[],true,true,'orders read only']);
  assert.doesNotMatch(JSON.stringify(ready),/VALUE|dev-secret|20000000/);
  // Reusing developer credentials, a legacy token, or switching writes on is called out.
  assert.match(JSON.stringify(configurationHealth({...full,HUBRISE_PRODUCTION_CLIENT_SECRET:'dev-secret'}).gaps),/developer client/);
  assert.match(JSON.stringify(configurationHealth({...full,HUBRISE_LUTON_PRODUCTION_TOKEN:'old'}).gaps),/legacy fixed token/);
  const risky=configurationHealth({...full,MEALDECK_LUTON_MARKETPLACE_WRITES:approved,MEALDECK_JUST_EAT_AUTO_ACCEPT:approved,
    MEALDECK_JUST_EAT_BRIDGE_CLIENT:'Flyt',MEALDECK_JUST_EAT_COURIER_REF:'JE'});
  assert.equal(risky.warnings.length,3);
  assert.deepEqual(queueHealth([{status:'new',seen:'2026-12-21T17:00:00.000Z',via:'callback'},{status:'new',diagnostic:'x'},
    {status:'accepted',historical:true,recovered:true,seen:'2026-12-21T17:30:00.000Z',via:'recovery'},{status:'cancelled',conflict:true}],now),
    {active:1,unmatched:1,historical:1,conflicts:1,recovered:1,lastSeen:'2026-12-21T17:30:00.000Z',lastVia:'recovery'});
});

test('kitchen alerts and printing follow the ticket state',()=>{
  const tickets=[{id:'a',status:'new'},{id:'b',status:'accepted',historical:true},{id:'c',status:'cancelled'},
    {id:'d',status:'new',diagnostic:'service_ref_unmatched'},{id:'e',status:'in_preparation',recovered:true}];
  assert.deepEqual(alertIds(tickets),['a','unmatched:d','e']);
  const printed=new Set();
  assert.deepEqual(printDecision(tickets[0],printed),{allowed:true,copy:false});
  printed.add('a');
  assert.deepEqual(printDecision(tickets[0],printed),{allowed:true,copy:true});
  for(const blocked of [tickets[1],tickets[2],tickets[3],{id:'p',status:'new',pending:true},{id:'k',status:'new',conflict:true},
    {id:'r',status:'rejected'},{id:'f',status:'delivery_failed'}])
    assert.equal(printDecision(blocked,printed).allowed,false);
});

// ---- Regression: verified Luton production evidence, 21 December 2026 ----
// A real order read from 175yq-0 carried exactly this tuple. Fixture content is synthetic.
const lutonEnv={MEALDECK_LUTON_MARKETPLACE_APPROVAL:approved,HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-0',
  HUBRISE_PRODUCTION_CLIENT_SECRET:'fixture-secret',HUBRISE_LUTON_PRODUCTION_TOKEN:'fixture-token',
  MEALDECK_UBER_EATS_BRIDGE_CLIENT:'Uber Eats Bridge'};
const luton=marketSettings(lutonEnv);
const real=(id,extra={})=>order(id,{created_by:'Uber Eats Bridge',channel:'Uber Eats',service_type:'delivery',service_type_ref:null,...extra});

test('Luton evidence: Uber Eats Bridge delivery with a null service ref is a kitchen ticket with courier unconfirmed',async()=>{
  assert.ok(luton,'Uber Eats needs no courier ref to be configured');
  const ticket=marketplaceTicket(real('ue1'),luton);
  assert.equal(ticket.channel,'Uber Eats');
  assert.equal(ticket.service,'delivery');
  assert.equal(ticket.courier,'unconfirmed');
  assert.equal(ticket.courierManaged,false,'courier responsibility is not assumed');
  assert.equal(ticket.carrier,'');
  assert.equal(ticket.fulfilment,undefined);
  assert.equal(ticket.diagnostic,undefined);
  assert.match(ticket.items[0],/Burger/);
  // It is stored from a signed callback, not dropped, and nothing is written to the provider
  // even if every write switch were on.
  const raw=JSON.stringify({resource_type:'order',event_type:'create',id:'evt-ue1',order_id:'ue1',location_id:'175yq-0',created_at:new Date().toISOString()});
  const q=queue();
  for(const settings of [luton,{...luton,write:true,autoAccept:true}]){
    const result=await ingest(new Request('https://example.org',{method:'POST',body:raw,
      headers:{'X-HubRise-Hmac-SHA256':createHmac('sha256',luton.secret).update(raw).digest('hex')}}),settings,q.record,
      async(_,init)=>{assert.equal(init.method,'GET');return Response.json(real('ue1'))});
    assert.equal(result.status,200);
  }
  assert.equal(q.tickets.get('ue1').courier,'unconfirmed');
  assert.deepEqual((await marketAction({action:'market_list'},{...luton,write:true},async()=>[ticket])).body.orders[0].steps,[]);
});

test('Luton evidence: every departure from the exact tuple fails closed as a visible diagnostic or is ignored',()=>{
  for(const [extra,reason] of [[{service_type_ref:'SOMETHING'},'service_ref_unmatched'],[{service_type_ref:''},'service_ref_unmatched'],
    [{service_type_ref:undefined},'service_ref_unmatched'],[{channel:'Uber Direct'},'service_ref_unmatched'],
    [{channel:undefined},'service_ref_unmatched'],[{service_type:'collection',service_type_ref:'TAKEAWAY'},'service_ref_unmatched'],
    [{service_type:'eat_in'},'service_type_unsupported']]){
    assert.equal(marketplaceTicket(real('x',extra),luton),null);
    assert.equal(sourceOrder(real('x',extra),luton).diagnostic,reason);
  }
  // Near-miss client names and other locations are not this source at all.
  for(const extra of [{created_by:'Uber Eats'},{created_by:'uber eats bridge'},{location_id:'175yq-1'}])
    assert.equal(sourceOrder(real('x',extra),luton),null);
  // A null ref never matches once a courier ref is configured, and never for another marketplace.
  assert.equal(marketplaceTicket(real('x'),marketSettings({...lutonEnv,MEALDECK_UBER_EATS_COURIER_REF:'UE-COURIER'})),null);
  assert.equal(marketSettings({...lutonEnv,MEALDECK_UBER_EATS_BRIDGE_CLIENT:undefined,MEALDECK_JUST_EAT_BRIDGE_CLIENT:'Flyt'}),null);
  const withJustEat=marketSettings({...lutonEnv,MEALDECK_JUST_EAT_BRIDGE_CLIENT:'Flyt',MEALDECK_JUST_EAT_COURIER_REF:'JE'});
  assert.equal(marketplaceTicket(real('x',{created_by:'Flyt',channel:'Just Eat'}),withJustEat),null);
});

test('Luton evidence: six completed orders are never replayed, and a seventh open order is recovered once',async()=>{
  const done=Array.from({length:6},(_,i)=>real('past'+i,{status:'completed',created_at:iso(-3600000*(i+1))}));
  const q=queue();
  const p=provider(done);
  const first=await recover(luton,q,p.transport,now);
  assert.deepEqual([first.status,first.body.checked,first.body.recorded,first.body.closedSkipped],[200,6,0,6]);
  assert.equal(q.tickets.size,0);
  assert.equal(q.log.length,0,'no ticket, alert or print source is created for completed history');
  assert.equal(p.calls.length,1,'completed history is not even re-read order by order');
  assert.match(p.calls[0],/created_by=Uber\+Eats\+Bridge/);
  const again=await recover(luton,q,provider([...done,real('live1')]).transport,now);
  assert.equal(again.body.recorded,1);
  assert.deepEqual([...q.tickets.keys()],['live1']);
  assert.equal(q.tickets.get('live1').courier,'unconfirmed');
  assert.deepEqual(alertIds([...q.tickets.values()]),['live1']);
});

// ---- Regression: verified bridge rk6jj at 175yq-0, Takeaway and delivery ref codes blank ----
const pickup=(id,extra={})=>real(id,{service_type:'collection',...extra});

test('Luton evidence: Uber Eats Bridge collection with a null ref is customer collection, distinct from delivery, with no courier',async()=>{
  const ticket=marketplaceTicket(pickup('c1'),luton);
  assert.equal(ticket.fulfilment,'collection');
  assert.equal(ticket.service,'collection');
  assert.equal(ticket.courierManaged,false);
  assert.equal(ticket.carrier,'');
  assert.equal(ticket.courier,undefined,'a collection never carries a courier state');
  assert.equal(ticket.diagnostic,undefined);
  const delivery=marketplaceTicket(real('d1'),luton);
  assert.equal(delivery.fulfilment,undefined);
  assert.equal(delivery.courier,'unconfirmed');
  // No provider write for a collection, whatever switches are on.
  assert.deepEqual((await marketAction({action:'market_list'},{...luton,write:true,autoAccept:true},async()=>[ticket])).body.orders[0].steps,[]);
});

test('Luton evidence: null-ref collection is isolated to the exact tuple and an explicit ref takes precedence',()=>{
  for(const [extra,reason] of [[{service_type_ref:''},'service_ref_unmatched'],[{service_type_ref:undefined},'service_ref_unmatched'],
    [{service_type_ref:'TAKEAWAY'},'service_ref_unmatched'],[{channel:'Uber Direct'},'service_ref_unmatched'],
    [{channel:undefined},'service_ref_unmatched'],[{service_type:'eat_in'},'service_type_unsupported']]){
    assert.equal(marketplaceTicket(pickup('x',extra),luton),null);
    assert.equal(sourceOrder(pickup('x',extra),luton).diagnostic,reason);
  }
  for(const extra of [{created_by:'Uber Eats'},{created_by:'uber eats bridge'},{location_id:'175yq-1'},{created_by:'Developer Tools'}])
    assert.equal(sourceOrder(pickup('x',extra),luton),null);
  // Explicit collection ref configured: only that ref matches; null is refused and delivery is unaffected.
  const explicit=marketSettings({...lutonEnv,MEALDECK_UBER_EATS_COLLECTION_REF:'UE-COLLECT'});
  assert.equal(marketplaceTicket(pickup('x'),explicit),null);
  assert.equal(sourceOrder(pickup('x'),explicit).diagnostic,'service_ref_unmatched');
  assert.equal(marketplaceTicket(pickup('x',{service_type_ref:'UE-COLLECT'}),explicit).fulfilment,'collection');
  assert.equal(marketplaceTicket(real('x'),explicit).courier,'unconfirmed');
  // Explicit courier ref configured, no collection ref: a null-ref delivery is refused, a null-ref collection still matches.
  const courierRef=marketSettings({...lutonEnv,MEALDECK_UBER_EATS_COURIER_REF:'UE-COURIER'});
  assert.equal(marketplaceTicket(real('x'),courierRef),null);
  assert.equal(marketplaceTicket(pickup('x'),courierRef).fulfilment,'collection');
  // No null-ref fallback for any other marketplace.
  const withOthers=marketSettings({...lutonEnv,MEALDECK_JUST_EAT_BRIDGE_CLIENT:'Flyt',MEALDECK_JUST_EAT_COURIER_REF:'JE',
    MEALDECK_DELIVEROO_BRIDGE_CLIENT:'Roo',MEALDECK_DELIVEROO_COURIER_REF:'ROO'});
  for(const [client,channel] of [['Flyt','Just Eat'],['Roo','Deliveroo']]){
    assert.equal(marketplaceTicket(pickup('x',{created_by:client,channel}),withOthers),null);
    assert.equal(sourceOrder(pickup('x',{created_by:client,channel}),withOthers).diagnostic,'collection_not_configured');
  }
});

test('Luton evidence: null-ref collections are deduplicated, and completed or cancelled ones are never replayed',async()=>{
  const closed=[pickup('cdone',{status:'completed',created_at:iso(-3600000)}),pickup('ccancel',{status:'cancelled',created_at:iso(-1800000)})];
  const q=queue();
  const first=await recover(luton,q,provider([...closed,pickup('copen')]).transport,now);
  assert.equal(first.body.recorded,1);
  assert.equal(first.body.closedSkipped,2);
  assert.deepEqual([...q.tickets.keys()],['copen']);
  assert.equal(q.tickets.get('copen').fulfilment,'collection');
  const events=q.log.length;
  const again=await recover(luton,q,provider([...closed,pickup('copen')]).transport,now);
  assert.equal(again.body.recorded,0,'the same order state is recorded once');
  assert.equal(q.log.length,events);
  assert.equal(q.tickets.size,1);
});
