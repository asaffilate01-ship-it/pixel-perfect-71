import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {handleDeveloperCallback} from '../../src/lib/mealdeck-hubrise-developer.server.ts';
const env={
 MEALDECK_SUPABASE_URL:'https://deliveryfixture.supabase.co',
 MEALDECK_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_delivery_fixture_public',
 MEALDECK_CHECKOUT_SERVER_KEY:'sb_secret_delivery_fixture_private',
 MEALDECK_TENANT_ID:'10000000-0000-4000-8000-000000000001',
 MEALDECK_LUTON_LOCATION_ID:'a0ba64ac-e268-44d3-8345-fce8d24999b6',
 HUBRISE_DEV_CLIENT_SECRET:'only-a-fixture',HUBRISE_DEV_CALLBACK_ENABLED:'true'
};
const target='https://mealdeck.co.uk/api/ops/hubrise?callback=developer';
test('server handler verifies the signed bytes before scoped database insert', async t=>{
 const rows=[];
 const original=globalThis.fetch;
 t.after(()=>{globalThis.fetch=original});
 globalThis.fetch=async (url,init)=>{
   if(new URL(String(url)).pathname==='/rest/v1/mealdeck_hubrise_dev_control')
     return Response.json([{admin_id:'test-owner'}]);
   assert.equal(new URL(String(url)).pathname,'/rest/v1/mealdeck_hubrise_dev_events');
   assert.match(new Headers(init.headers).get('Prefer'),/ignore-duplicates/);
   rows.push(JSON.parse(String(init.body)));
   return new Response(null,{status:201});
 };
 for(const event_type of ['create','update']){
  const body=JSON.stringify({resource_type:'order',event_type,id:'fixture-'+event_type,location_id:'1jrrr-0',order_id:'example',created_at:new Date().toISOString(),new_state:{status:event_type==='update'?'cancelled':'new',customer:'private'}});
  const sign=createHmac('sha256',env.HUBRISE_DEV_CLIENT_SECRET).update(body).digest('hex');
  const request=(data=body)=>new Request(target,{method:'POST',body:data,headers:{'X-HubRise-Hmac-SHA256':sign}});
  assert.equal((await handleDeveloperCallback(request(body+' '),env)).status,401);
  assert.equal((await handleDeveloperCallback(request(),{...env,HUBRISE_DEV_CALLBACK_ENABLED:'false'})).status,503);
  assert.equal((await handleDeveloperCallback(request(),{...env,HUBRISE_PRODUCTION_CLIENT_SECRET:env.HUBRISE_DEV_CLIENT_SECRET})).status,503);
  assert.equal((await handleDeveloperCallback(request(),env)).status,204);
 }
 assert.deepEqual(rows,['create','update'].map(type=>({tenant_id:env.MEALDECK_TENANT_ID,location_id:env.MEALDECK_LUTON_LOCATION_ID,event_id:'fixture-'+type,order_id:'example',cancelled:type==='update'})));
});

test('production route handles partial signed events and requests retry on database failure', async t=>{
  const {handleHubriseDeveloperRequest}=await import('../../src/lib/mealdeck-hubrise-developer.server.ts');
  const prod={...env,HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-0',HUBRISE_PRODUCTION_CLIENT_SECRET:'prod-fixture',
    HUBRISE_LUTON_PRODUCTION_TOKEN:'test-only',MEALDECK_LUTON_MARKETPLACE_APPROVAL:'signed-off',
    MEALDECK_JUST_EAT_BRIDGE_CLIENT:'FlytFixture',MEALDECK_JUST_EAT_COURIER_REF:'driver'};
  const url='https://mealdeck.co.uk/api/ops/hubrise?callback=production';
  const body=JSON.stringify({resource_type:'order',event_type:'create',location_id:'175yq-0',
    order_id:'test-1',id:'event-1',created_at:new Date().toISOString()});
  const req=(secret=prod.HUBRISE_PRODUCTION_CLIENT_SECRET)=>new Request(url,{method:'POST',body,headers:{
    'X-HubRise-Hmac-SHA256':createHmac('sha256',secret).update(body).digest('hex')}});
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original});
  const calls=[];
  let fail=true;
  globalThis.fetch=async (destination,init)=>{
    const path=new URL(String(destination)).pathname;
    calls.push(path);
    if(path==='/v1/locations/175yq-0/orders/test-1'){
      assert.equal(init.method,'GET');
      return Response.json({id:'test-1',location_id:'175yq-0',created_by:'FlytFixture',
        service_type:'delivery',service_type_ref:'driver',created_at:new Date().toISOString(),
        status:'new',items:[{product_name:'Burger',quantity:1}]});
    }
    assert.equal(path,'/rest/v1/rpc/mealdeck_luton_market');
    const args=JSON.parse(init.body);
    assert.equal(args.p_op,'record');
    assert.equal(args.p_actor,null);
    assert.equal(args.p_site,'175yq-0');
    return fail?Response.json({message:'unavailable'},{status:400}):Response.json(true);
  };
  assert.equal((await handleHubriseDeveloperRequest(req(env.HUBRISE_DEV_CLIENT_SECRET),prod)).status,403);
  assert.equal(calls.length,0);
  assert.equal((await handleHubriseDeveloperRequest(req(),prod)).status,503);
  fail=false;
  assert.equal((await handleHubriseDeveloperRequest(req(),prod)).status,200);
  assert.equal(calls.length,4);
});
