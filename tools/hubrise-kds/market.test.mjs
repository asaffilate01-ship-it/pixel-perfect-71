import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {marketSettings,marketAction,marketplaceTicket,ingest,steps} from './market.mjs';
import {observe,allowed} from './actions.mjs';

const env={MEALDECK_LUTON_MARKETPLACE_APPROVAL:'signed-off',
 HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-0',HUBRISE_PRODUCTION_CLIENT_SECRET:'test-only',
 HUBRISE_LUTON_PRODUCTION_TOKEN:'fixture',MEALDECK_JUST_EAT_BRIDGE_CLIENT:'FlytFixture',
 MEALDECK_JUST_EAT_COURIER_REF:'platform',MEALDECK_LUTON_MARKETPLACE_WRITES:'signed-off'};
const cfg=marketSettings(env);
const row={id:'a1',location_id:cfg.site,created_by:'FlytFixture',service_type:'delivery',
 service_type_ref:'platform',status:'new',expected_time:new Date(Date.now()+1800000).toISOString(),created_at:new Date().toISOString(),total:'41.60 GBP',
 customer:{first_name:'Jane',last_name:'Doe',phone:'private'},ref:'JE123',collection_code:'22',
 items:[{quantity:1,product_name:'Wrap',options:[{quantity:2,name:'Cheese'}]}]};
const event={resource_type:'order',event_type:'create',id:'unique',order_id:row.id,
 location_id:cfg.site,new_state:row,created_at:row.created_at};
function signed(e,change=''){
 const raw=JSON.stringify(e);
 return new Request('https://example.org',{method:'POST',body:raw+change,
 headers:{'X-HubRise-Hmac-SHA256':createHmac('sha256',cfg.secret).update(raw).digest('hex')}});
}
test('disabled by default and rejects developer scope',()=>{
 assert.equal(marketSettings({}),null);
 assert.equal(marketSettings({...env,HUBRISE_LUTON_PRODUCTION_LOCATION:'1jrrr-0'}),null);
 assert.equal(marketplaceTicket({...row,created_by:'Developer Tools'},cfg),null);
});
test('verify exact bytes, location and order before writing',async()=>{
 for(const req of [signed(event,' '),signed({...event,location_id:'other'}),signed({...event,order_id:'bad'})])
  assert.ok((await ingest(req,cfg,assert.fail,assert.fail)).status>=400);
});
test('signed ticket stores limited projection and waits for storage',async()=>{
 let saved;
 assert.equal((await ingest(signed(event),{...cfg,write:false},async(op,arg)=>{assert.equal(op,'record');saved=arg},async()=>Response.json(row))).status,200);
 assert.equal(saved.ticket.guest,'Jane D.');
 assert.equal(saved.ticket.channel,'Just Eat');
 assert.equal(saved.ticket.ref,'JE123');
 assert.match(saved.ticket.items[0],/2 × Cheese/);
 assert.doesNotMatch(JSON.stringify(saved),/private|Doe/);
 await assert.rejects(ingest(signed(event),cfg,async()=>{throw Error('unavailable')},async()=>Response.json(row)));
});
test('exclude restaurant delivery and block manual platform completion',async()=>{
 const other={...event,new_state:{...row,service_type_ref:'restaurant'}};
 // Out-of-mapping orders from a verified source are kept only as a content-free diagnostic.
 let diagnostic;
 assert.equal((await ingest(signed(other),cfg,async(op,arg)=>{assert.equal(op,'record');diagnostic=arg.ticket},async()=>Response.json(other.new_state))).status,200);
 assert.equal(diagnostic.diagnostic,'service_ref_unmatched');
 assert.deepEqual(diagnostic.items,[]);
 assert.doesNotMatch(JSON.stringify(diagnostic),/Jane|Wrap|41\.60/);
 // Another client at the same location is ignored entirely.
 const foreign={...row,created_by:'Some Other App'};
 assert.equal((await ingest(signed(event),cfg,assert.fail,async()=>Response.json(foreign))).status,200);
 assert.deepEqual(steps({channel:'Just Eat',status:'accepted'}),['in_preparation']);
 assert.deepEqual(steps({status:'new',pending:true}),[]);
 assert.deepEqual(allowed({courierManaged:true,status:'in_delivery'}),[]);
});
test('fresh read and reservation prevent duplicate writes',async()=>{
 const calls=[];
 const request=async(url,opt)=>{calls.push(opt.method);return Response.json({...row,status:opt.method==='PATCH'?'accepted':'new',confirmed_time:opt.method==='PATCH'?row.expected_time:null})};
 let reserved=false;
 const store=async op=>{if(op==='settle')return true;assert.equal(op,'reserve');if(reserved)return false;reserved=true;return true};
 const input={action:'market_update',id:'a1',from:'new',to:'accepted'};
 assert.equal((await marketAction(input,{...cfg,write:false},assert.fail,assert.fail)).status,409);
 assert.equal((await marketAction(input,cfg,store,request)).status,200);
 assert.equal((await marketAction(input,cfg,store,request)).status,409);
 assert.deepEqual(calls,['GET','PATCH','GET']);
});
test('record repeated transitions and freeze terminal reversal',()=>{
 const m=new Map(),seen=[];
 for(const status of ['in_delivery','completed','completed','in_delivery','completed']){
  const t=observe(m,{id:'1',status},(event)=>seen.push(event));
  if(t.conflict)assert.deepEqual(allowed(t),[]);
 }
 assert.deepEqual(seen,['received','received','received','terminal conflict','received']);
});

test('scope and write controls reject other stores, mismatched orders and stale events',async()=>{
  assert.equal(marketSettings({...env,HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-1'}),null);
  for(const extra of [{account_id:'other'},{created_at:new Date(0).toISOString()}]){
    assert.equal((await ingest(signed({...event,...extra}),cfg,assert.fail,assert.fail)).status,422);
  }
  for(const extra of [{location_id:'other'},{id:'another'}]){
    assert.equal((await ingest(signed(event),cfg,assert.fail,async()=>Response.json({...row,...extra}))).status,503);
  }
  assert.equal((await ingest(signed({...event,new_state:{status:'cancelled'}}),cfg,assert.fail,async()=>Response.json(row))).status,503);
});

test('active order acknowledgement follows durable storage and does not imply approval to accept',async()=>{
  const calls=[];
  const response=await ingest(signed(event),cfg,async op=>{calls.push(op);return true},async(url,init)=>{
    assert.ok(url.endsWith('/orders/a1'));
    calls.push(init.method);
    if(init.method==='PATCH')assert.deepEqual(JSON.parse(init.body),{status:'received'});
    return Response.json({...row,status:init.method==='PATCH'?'received':'new'});
  });
  assert.equal(response.status,200);
  assert.deepEqual(calls,['GET','record','claim','PATCH','settle']);
});

test('failed storage or an existing claim prevents any status write',async()=>{
  for(const fail of [true,false]){
    const run=ingest(signed(event),cfg,async op=>{
      if(op==='record' && fail)throw Error('storage');
      return op==='record';
    },async(_,init)=>{assert.equal(init.method,'GET');return Response.json(row)});
    if(fail)await assert.rejects(run,/storage/);
    else assert.equal((await run).status,503);
  }
});

test('production registration pins UK Luton and never overwrites another subscription',async()=>{
  const {productionSubscription}=await import('./subscription.mjs');
  for(const scenario of ['wrong','occupied','empty','check']){
    let data=scenario==='occupied'?{url:'https://example.org',events:{order:['create']}}:{url:null,events:{}};
    let posts=0;
    const result=await productionSubscription(cfg,scenario!=='check',async(url,init)=>{
      assert.equal(init.redirect,'manual');
      if(url.endsWith('/location'))return Response.json({id:scenario==='wrong'?'1jrrr-0':cfg.site,account:{id:'175yq',currency:'GBP'}});
      if(init.method==='POST'){
        posts++;
        data=JSON.parse(init.body);
      }
      return Response.json(data);
    });
    assert.equal(posts,scenario==='empty'?1:0);
    assert.equal(result,scenario==='empty'?'registered':scenario==='check'?'absent':'conflict');
    if(posts)assert.equal(data.url,'https://mealdeck.co.uk/api/ops/hubrise?callback=production');
  }
});

test('Deliveroo requires a mapped rider service and separate approval for writes',async()=>{
  const settings={...env,MEALDECK_DELIVEROO_BRIDGE_CLIENT:'RooFixture',MEALDECK_DELIVEROO_COURIER_REF:'rider'};
  const order={...row,created_by:'RooFixture',service_type_ref:'rider'};
  assert.equal(marketplaceTicket(order,cfg),null);
  const read=marketSettings(settings);
  assert.equal(marketplaceTicket({...order,service_type_ref:'restaurant'},read),null);
  assert.equal(marketplaceTicket({...order,service_type:'collection'},read),null);
  const ticket=marketplaceTicket(order,read);
  assert.equal(ticket.carrier,'Deliveroo courier');
  const list=async config=>(await marketAction({action:'market_list'},config,async()=>[ticket])).body.orders[0].steps;
  assert.deepEqual(await list(read),[]);
  const live={...settings,MEALDECK_DELIVEROO_WRITES:'signed-off'};
  assert.deepEqual(await list(marketSettings(live)),['accepted','rejected']);
  assert.deepEqual(await list(marketSettings({...live,MEALDECK_LUTON_MARKETPLACE_WRITES:''})),[]);
  assert.equal(marketSettings({...settings,MEALDECK_DELIVEROO_BRIDGE_CLIENT:'FlytFixture'}),null);
});

test('full order payload projects bundles, modifiers, refs, charges, discounts and payments without inventing amounts',()=>{
 const ticket=marketplaceTicket({...row,customer_id:'a101',deals:{'0':{name:'Ace Meal',ref:'MEAL'}},
  items:[{product_name:'Ace',sku_name:'Standard',sku_ref:'ACE-1',quantity:'2.0',price:'7.49 GBP',tax_rate:'20.0',
    deal_line:{deal_key:'0',label:'Main'},options:[{option_list_name:'Upgrade',name:'Fries',ref:'FRIES',quantity:2,price:'1.00 GBP'},
     {option_list_name:'Ingredients',name:'Onion',ref:'ONION',removed:true}]}],
  discounts:[{name:'Offer',ref:'OFF',price_off:'1.50 GBP'},{name:'old',deleted:true,price_off:'9.00 GBP'}],
  charges:[{name:'Delivery',ref:'DEL',price:'2.50 GBP',tax_rate:'20.0'}],
  payments:[{name:'Card',ref:'ONLINE',amount:'41.60 GBP',card_number:'never retain'}],
  customer:{first_name:'Jane',last_name:'Doe',phone:'private',address:'private'},seller_notes:'Ready at pass'},cfg);
 assert.equal(ticket.details.items[0].skuRef,'ACE-1');
 assert.equal(ticket.details.items[0].options[0].ref,'FRIES');
 assert.equal(ticket.details.items[0].options[0].group,'Upgrade');
 assert.equal(ticket.details.items[0].options[0].quantity,'2');
 assert.equal(ticket.details.deals[0].ref,'MEAL');
 assert.match(ticket.items[0],/Ace Meal \/ Main/);
 assert.match(ticket.items[0],/Upgrade: 2 × Fries/);
 assert.match(ticket.items[0],/REMOVE Onion/);
 assert.equal(ticket.details.discounts.length,1);
 assert.equal(ticket.details.discounts[0].ref,'OFF');
 assert.equal(ticket.details.charges[0].taxRate,'20.0');
 assert.equal(ticket.details.payments[0].ref,'ONLINE');
 assert.equal(ticket.details.customerId,'a101');
 assert.equal(ticket.details.serviceRef,'platform');
 assert.deepEqual(ticket.totals,['Total 41.60 GBP']);
 assert.doesNotMatch(JSON.stringify(ticket),/private|Doe|never retain/);
 assert.match(ticket.financialLines.join(' '),/Payment: Card 41.60 GBP/);
});
test('missing expected time still records a received order but requires staff to set acceptance time',async()=>{
 const noTime={...row,expected_time:null,customer_id:null};
 const writeCalls=[];
 const result=await ingest(signed(event),{...cfg,autoAccept:true},async(op,arg)=>{
  if(op==='record'){assert.equal(arg.ticket.due,'');assert.equal(arg.ticket.details.customerId,null);}
  return true;
 },async(_,init)=>{
  if(init.method==='PATCH')writeCalls.push(JSON.parse(init.body));
  return Response.json({...noTime,status:writeCalls.length?'received':'new'});
 });
 assert.equal(result.status,200);
 assert.deepEqual(writeCalls,[{status:'received'}]);
});

test('managed token lookup waits for a signed in-scope event and never falls back to placeholder token',async()=>{
 let loaded=0;
 const managed={...cfg,write:false,token:'managed-pending',loadToken:async()=>{loaded++;return 'decrypted-fixture'}};
 assert.equal((await ingest(signed(event,' '),managed,assert.fail,assert.fail)).status,403);
 assert.equal((await ingest(signed({...event,location_id:'other'}),managed,assert.fail,assert.fail)).status,422);
 assert.equal(loaded,0);
 assert.equal((await ingest(signed(event),{...managed,loadToken:async()=>null},assert.fail,assert.fail)).status,503);
 assert.equal((await ingest(signed(event),managed,async()=>true,async(_,init)=>{
  assert.equal(init.headers['X-Access-Token'],'decrypted-fixture');
  return Response.json(row);
 })).status,200);
 assert.equal(loaded,1);
});
