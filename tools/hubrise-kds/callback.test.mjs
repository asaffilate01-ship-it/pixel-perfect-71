import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {callback} from './callback.mjs';

const now=Date.now();
const event={id:'evt1',order_id:'order1',resource_type:'order',event_type:'update',
  location_id:'1jrrr-0',created_at:new Date(now).toISOString(),new_state:{status:'cancelled',customer:'private'}};
const body=JSON.stringify(event,null,2);
function make(raw, signed=raw) {
  const headers=signed ? {'X-HubRise-Hmac-SHA256':createHmac('sha256','fixture').update(signed).digest('hex')} : {};
  return new Request('https://example.invalid',{method:'POST',body:raw,headers});
}
test('raw signature, minimal evidence, retry on store failure',async()=>{
  const saved=[];
  assert.equal(await callback(make(body),'fixture',async row=>saved.push(row),now),204);
  assert.deepEqual(saved,[{event_id:'evt1',order_id:'order1',cancelled:true}]);
  assert.equal(await callback(make(body),'fixture',async()=>{throw Error()},now),503);
});
test('reject missing, forged, reserialised and oversized requests before writes',async()=>{
  let calls=0;
  for(const [request,status] of [[make(body,null),401],[make(body,'forged'),401],
    [make(JSON.stringify(event),body),401],[make('x'.repeat(262145)),413],[make('{'),400]]) {
    assert.equal(await callback(request,'fixture',()=>calls++,now),status);
  }
  assert.equal(calls,0);
});
test('reject wrong scope, malformed and expired events',async()=>{
  let calls=0;
  for(const change of [{account_id:'other'},{location_id:'other'},{resource_type:'customer'},
    {order_id:123},{created_at:'bad'},{created_at:new Date(now-3600001).toISOString()}]) {
    assert.equal(await callback(make(JSON.stringify({...event,...change})),'fixture',()=>calls++,now),422);
  }
  assert.equal(calls,0);
});
