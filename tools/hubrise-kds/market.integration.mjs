// Isolated PostgreSQL only. No environment credentials or network requests.
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {createHmac} from 'node:crypto';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {ingest,marketAction} from './market.mjs';

const db=new PGlite();
const tenant='94f97f02-70ec-445a-87a4-b51c0956d193', location='a0ba64ac-e268-44d3-8345-fce8d24999b6';
const cfg={site:'175yq-0',secret:'fixture-only',token:'fake',write:true,autoAccept:true,
  sources:new Map([['RooFixture',{name:'Deliveroo',service:'rider'}],['FlytFixture',{name:'Just Eat',service:'platform'}],['UberFixture',{name:'Uber Eats',service:'other'}]])};
const staff='20000000-0000-4000-8000-000000000001';
before(async()=>{
  await db.exec('create role anon;create role authenticated;create role service_role;');
  await db.exec(await readFile(new URL('./sql/luton-market.sql',import.meta.url),'utf8'));
  await db.exec('set role service_role');
});
after(async()=>db.close());
const store=(actor=null,site=cfg.site,scope=tenant)=>async(op,arg)=>
  (await db.query('select public.mealdeck_luton_market($1,$2,$3,$4,$5,$6) as result',
    [scope,location,site,op,JSON.stringify(arg),actor])).rows[0].result;
const lookup=async id=>(await store(staff)('list',{})).find(t=>t.id===id);
function fixture(id,extra={}){
  const row={id,location_id:cfg.site,status:'new',service_type:'delivery',service_type_ref:'platform',
    created_by:'FlytFixture',created_at:new Date().toISOString(),expected_time_pickup:true,
    expected_time:new Date(Date.now()+1800000).toISOString(),items:[{product_name:'Wrap',quantity:1}],...extra};
  const patches=[];
  async function transport(url,init){
    assert.equal(url,'https://api.hubrise.com/v1/locations/175yq-0/orders/'+id);
    assert.equal(init.redirect,'manual');
    if(init.method==='PATCH'){
      const patch=JSON.parse(init.body);
      assert.equal((await lookup(id)).pending,true);
      patches.push(patch);
      Object.assign(row,patch);
    }
    return Response.json(row);
  }
  async function event(num,send=transport,settings=cfg){
    const raw=JSON.stringify({resource_type:'order',event_type:num?'update':'create',id:id+'-'+num,
      location_id:cfg.site,order_id:id,created_at:new Date(Date.now()-20000+num*1000).toISOString()});
    const req=new Request('https://example.org',{method:'POST',body:raw,headers:{
      'X-HubRise-Hmac-SHA256':createHmac('sha256',cfg.secret).update(raw).digest('hex')}});
    return (await ingest(req,settings,store(),send)).status;
  }
  async function move(to,minutes){
    return (await marketAction({action:'market_update',id,from:row.status,to,minutes},cfg,store(staff),transport)).status;
  }
  return {row,event,patches,move,transport};
}
test('signed partial event through completion with platform-only handoff and repeated event',async()=>{
  const f=fixture('complete');
  assert.equal(await f.event(0),200);
  assert.deepEqual(f.patches,[{status:'received'},{status:'accepted',confirmed_time:f.row.expected_time}]);
  assert.equal((await lookup(f.row.id)).confirmed,f.row.expected_time);
  await f.event(0);
  assert.equal(f.patches.length,2);
  for(const step of ['in_preparation','awaiting_collection']){
    assert.equal(await f.move(step),200);
    assert.equal((await lookup(f.row.id)).status,step);
  }
  assert.equal(await f.move('in_delivery'),409);
  for(const [i,step] of ['in_delivery','completed'].entries()){
    f.row.status=step;
    assert.equal(await f.event(i+1),200);
    assert.equal((await lookup(f.row.id)).status,step);
  }
  assert.equal(await f.move('accepted'),409);
});
test('Uber is acknowledged but never auto-accepted. Staff time overrides are verified',async()=>{
  const f=fixture('staff',{created_by:'UberFixture',service_type_ref:'other',expected_time_pickup:false});
  await f.event(0);
  assert.deepEqual(f.patches,[{status:'received'}]);
  assert.equal(await f.move('accepted','121'),409);
  assert.equal(await f.move('accepted','35'),200);
  const t=await lookup(f.row.id);
  assert.equal(t.pickup,false);
  assert.ok(Math.abs(Date.parse(t.confirmed)-Date.now()-2100000)<5000);
});
test('uncertain acknowledgement reconciles on signed retry without another PATCH',async()=>{
  const f=fixture('timeout');
  await assert.rejects(f.event(0,async(url,init)=>{
    const response=await f.transport(url,init);
    if(init.method==='PATCH')throw Error('lost response');
    return response;
  }),/lost response/);
  assert.equal((await lookup(f.row.id)).pending,true);
  assert.equal(await f.event(0),200);
  assert.deepEqual(f.patches.map(x=>x.status),['received','accepted']);
  assert.equal((await lookup(f.row.id)).pending,false);
});
test('cancellation wins over in-flight acceptance and blocks further action',async()=>{
  const f=fixture('cancel');
  await f.event(0,async(url,init)=>{
    const response=await f.transport(url,init);
    if(init.method==='PATCH' && f.row.status==='accepted'){
      f.row.status='cancelled';
      await f.event(1);
    }
    return response;
  });
  assert.equal((await lookup('cancel')).status,'cancelled');
  assert.equal(await f.move('in_preparation'),409);
  f.row.status='in_preparation';
  await f.event(2);
  const stopped=await lookup('cancel');
  assert.equal(stopped.status,'cancelled');
  assert.equal(stopped.conflict,true);
});
test('concurrent claims have one winner. No auto-accept for past slots',async()=>{
  const f=fixture('race',{expected_time:'2020-01-01T00:00:00Z'});
  await Promise.all([f.event(0),f.event(0)]);
  assert.deepEqual(f.patches,[{status:'received'}]);
  assert.equal((await lookup('race')).status,'received');
});
test('wrong tenant, developer location and browser roles cannot access the queue',async()=>{
  await assert.rejects(store(staff,'1jrrr-0')('list',{}),/scope/);
  await assert.rejects(store(staff,cfg.site,staff)('list',{}),/scope/);
  for(const role of ['anon','authenticated']){
    await db.exec('set role '+role);
    await assert.rejects(store(staff)('list',{}),/permission denied/);
    await assert.rejects(db.query('select * from mealdeck_private.luton_market_queue'),/permission denied/);
  }
  await db.exec('set role service_role');
});

test('Deliveroo records read-only first, acknowledges once and leaves completion to the rider',async()=>{
  const f=fixture('rider',{created_by:'RooFixture',service_type_ref:'rider'});
  assert.equal(await f.event(0),200);
  assert.equal((await lookup('rider')).channel,'Deliveroo');
  assert.deepEqual(f.patches,[]);
  assert.equal(await f.move('accepted'),409);
  const live={...cfg,deliverooWrite:true};
  await f.event(1,f.transport,live);
  await f.event(1,f.transport,live);
  assert.deepEqual(f.patches,[{status:'received'}]);
  const move=async to=>(await marketAction({action:'market_update',id:'rider',from:f.row.status,to},live,store(staff),f.transport)).status;
  assert.equal(await move('accepted'),200);
  assert.equal(await move('cancelled'),409);
  assert.equal(await move('in_preparation'),200);
  assert.equal(await move('awaiting_collection'),200);
  assert.equal(await move('in_delivery'),409);
  for(const [i,status] of ['in_delivery','completed'].entries()){
    f.row.status=status;
    assert.equal(await f.event(i+2,f.transport,live),200);
    assert.equal((await lookup('rider')).status,status);
  }
});

// ---- Read-only ingestion, diagnostics and missed-order recovery --------
const readOnly={site:'175yq-0',secret:'fixture-only',token:'fake',write:false,autoAccept:false,
  sources:new Map([['UberFixture',{name:'Uber Eats',service:'UE-COURIER',collection:'UE-COLLECT'}]])};
const uber=(id,extra={})=>({id,location_id:'175yq-0',created_by:'UberFixture',status:'new',service_type:'delivery',
  service_type_ref:'UE-COURIER',created_at:new Date(Date.now()-300000).toISOString(),
  expected_time:new Date(Date.now()+1500000).toISOString(),ref:'UE-'+id,items:[{product_name:'Burger',quantity:1}],...extra});
function uberProvider(orders){
  return async(url,init)=>{
    assert.equal(init.method,'GET','read-only path must never write to the provider');
    const u=new URL(url), single=u.pathname.split('/orders/')[1];
    if(single)return Response.json(orders.find(o=>o.id===single));
    return Response.json(orders.filter(o=>o.created_by===u.searchParams.get('created_by')));
  };
}
const sweep=(orders)=>import('./market.mjs').then(m=>m.recover(readOnly,{list:store(staff),record:store()},uberProvider(orders)));
async function signedEvent(id,eventId,orders,offset=0){
  const raw=JSON.stringify({resource_type:'order',event_type:'update',id:eventId,location_id:'175yq-0',order_id:id,
    created_at:new Date(Date.now()+offset).toISOString()});
  return (await ingest(new Request('https://example.org',{method:'POST',body:raw,headers:{
    'X-HubRise-Hmac-SHA256':createHmac('sha256',readOnly.secret).update(raw).digest('hex')}}),readOnly,store(),uberProvider(orders))).status;
}
test('recovery stores a missed order once and repeated sweeps add no events',async()=>{
  const orders=[uber('rec-1'),uber('rec-coll',{service_type:'collection',service_type_ref:'UE-COLLECT'})];
  const first=await sweep(orders);
  assert.equal(first.body.recorded,2);
  const ticket=await lookup('rec-1');
  assert.equal(ticket.recovered,true);
  assert.equal(ticket.pending,false);
  assert.equal((await lookup('rec-coll')).fulfilment,'collection');
  // The service role cannot read the private tables directly, so count as the test database owner.
  const count=async()=>{
    await db.exec('reset role');
    try{return Number((await db.query("select count(*) n from mealdeck_private.luton_market_events where ticket_id like 'rec-%'")).rows[0].n)}
    finally{await db.exec('set role service_role')}
  };
  assert.equal(await count(),2);
  assert.equal((await sweep(orders)).body.recorded,0);
  assert.equal((await Promise.all([sweep(orders),sweep(orders)])).reduce((n,r)=>n+r.body.recorded,0),0);
  assert.equal(await count(),2);
  // The delayed original notification for the same state changes nothing visible.
  assert.equal(await signedEvent('rec-1','late-create',orders,-120000),200);
  assert.equal((await lookup('rec-1')).status,'new');
});
test('missed cancellation stops the ticket and no later source can reopen it',async()=>{
  const orders=[uber('stop-1',{status:'accepted'})];
  await sweep(orders);
  orders[0].status='cancelled';
  assert.equal((await sweep(orders)).body.recorded,1);
  assert.equal((await lookup('stop-1')).status,'cancelled');
  // A provider read that later claims the order is open again is ignored by recovery…
  orders[0].status='in_preparation';
  const again=await sweep(orders);
  assert.deepEqual([again.body.recorded,again.body.reopenedIgnored],[0,1]);
  // …and a signed event with the same claim only raises the conflict warning.
  assert.equal(await signedEvent('stop-1','reopen-1',orders,1000),200);
  const after=await lookup('stop-1');
  assert.equal(after.status,'cancelled');
  assert.equal(after.conflict,true);
});
test('closed history is never imported and unmatched orders are stored without content',async()=>{
  const orders=[uber('old-done',{status:'completed'}),uber('old-cancelled',{status:'cancelled'}),
    uber('odd-1',{service_type_ref:'RESTAURANT',customer:{first_name:'Private'}})];
  const result=await sweep(orders);
  assert.deepEqual([result.body.recorded,result.body.closedSkipped,result.body.diagnostics],[1,2,1]);
  assert.equal(await lookup('old-done'),undefined);
  assert.equal(await lookup('old-cancelled'),undefined);
  const odd=await lookup('odd-1');
  assert.equal(odd.diagnostic,'service_ref_unmatched');
  assert.deepEqual(odd.items,[]);
  assert.doesNotMatch(JSON.stringify(odd),/Private|Burger/);
  // Fixing the mapping lets the same order become a normal ticket on the next sweep.
  orders[2].service_type_ref='UE-COURIER';
  assert.equal((await sweep(orders)).body.recorded,1);
  assert.equal((await lookup('odd-1')).diagnostic,undefined);
  assert.match((await lookup('odd-1')).items[0],/Burger/);
});
test('recovery cannot read or write another tenant, location or site',async()=>{
  const {recover}=await import('./market.mjs');
  const otherTenant='30000000-0000-4000-8000-000000000003';
  for(const stores of [{list:store(staff,readOnly.site,otherTenant),record:store()},{list:store(staff,'1jrrr-0'),record:store()},
    {list:store(staff),record:store(null,readOnly.site,otherTenant)}])
    await assert.rejects(recover(readOnly,stores,uberProvider([uber('iso-1')])),/scope/);
  assert.equal(await lookup('iso-1'),undefined);
  // The system may record; a staff identity cannot record and the system cannot list.
  await assert.rejects(store(staff)('record',{event:'x',at:new Date().toISOString(),ticket:{id:'iso-2',status:'new',channel:'Uber Eats'}}),/operation/);
  await assert.rejects(store()('list',{}),/operation/);
});
