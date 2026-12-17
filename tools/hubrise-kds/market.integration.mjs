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
