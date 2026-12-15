import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {marketSettings,marketAction,marketplaceTicket,ingest,steps} from './market.mjs';
import {observe,allowed} from './actions.mjs';

const env={MEALDECK_LUTON_MARKETPLACE_APPROVAL:'signed-off',
 HUBRISE_LUTON_PRODUCTION_LOCATION:'fixture-1',HUBRISE_PRODUCTION_CLIENT_SECRET:'test-only',
 HUBRISE_LUTON_PRODUCTION_TOKEN:'fixture',MEALDECK_JUST_EAT_BRIDGE_CLIENT:'FlytFixture',
 MEALDECK_JUST_EAT_COURIER_REF:'platform',MEALDECK_LUTON_MARKETPLACE_WRITES:'signed-off'};
const cfg=marketSettings(env);
const row={id:'a1',location_id:cfg.site,created_by:'FlytFixture',service_type:'delivery',
 service_type_ref:'platform',status:'new',created_at:new Date().toISOString(),total:'41.60 GBP',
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
  assert.ok((await ingest(req,cfg,assert.fail)).status>=400);
});
test('signed ticket stores limited projection and waits for storage',async()=>{
 let saved;
 assert.equal((await ingest(signed(event),cfg,async(op,arg)=>{assert.equal(op,'record');saved=arg})).status,200);
 assert.equal(saved.ticket.guest,'Jane D.');
 assert.equal(saved.ticket.channel,'Just Eat');
 assert.equal(saved.ticket.ref,'JE123');
 assert.match(saved.ticket.items[0],/2 × Cheese/);
 assert.doesNotMatch(JSON.stringify(saved),/private|Doe/);
 await assert.rejects(ingest(signed(event),cfg,async()=>{throw Error('unavailable')}));
});
test('exclude restaurant delivery and block manual platform completion',async()=>{
 const other={...event,new_state:{...row,service_type_ref:'restaurant'}};
 assert.equal((await ingest(signed(other),cfg,assert.fail)).status,200);
 assert.deepEqual(steps({channel:'Just Eat',status:'accepted'}),['in_preparation']);
 assert.deepEqual(steps({status:'new',pending:true}),[]);
 assert.deepEqual(allowed({courierManaged:true,status:'in_delivery'}),[]);
});
test('fresh read and reservation prevent duplicate writes',async()=>{
 const calls=[];
 const request=async(url,opt)=>{calls.push(opt.method);return Response.json({...row,status:opt.method==='PATCH'?'accepted':'new'})};
 let reserved=false;
 const store=async op=>{assert.equal(op,'reserve');if(reserved)return false;reserved=true;return true};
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
