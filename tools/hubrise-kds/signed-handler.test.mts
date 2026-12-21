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

test('read-only Uber Eats callbacks store collection and unmatched orders and never write to the provider', async t=>{
  const {handleHubriseDeveloperRequest}=await import('../../src/lib/mealdeck-hubrise-developer.server.ts');
  const {approvals}=await import('./market.mjs');
  const approved=['signed-off','approved','enabled','true'].find(v=>approvals({MEALDECK_LUTON_MARKETPLACE_APPROVAL:v}).approval)!;
  const prod={...env,HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-0',HUBRISE_PRODUCTION_CLIENT_SECRET:'prod-fixture',
    HUBRISE_LUTON_PRODUCTION_TOKEN:'test-only',MEALDECK_LUTON_MARKETPLACE_APPROVAL:approved,
    MEALDECK_UBER_EATS_BRIDGE_CLIENT:'UberFixture',MEALDECK_UBER_EATS_COURIER_REF:'UE-COURIER',MEALDECK_UBER_EATS_COLLECTION_REF:'UE-COLLECT'};
  const orders:Record<string,object>={
    'coll-1':{service_type:'collection',service_type_ref:'UE-COLLECT'},
    'odd-1':{service_type:'delivery',service_type_ref:'RESTAURANT'},
    'else-1':{service_type:'delivery',service_type_ref:'UE-COURIER',created_by:'Another App'}};
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original});
  const recorded:any[]=[];
  globalThis.fetch=async (destination,init)=>{
    const path=new URL(String(destination)).pathname;
    if(path.startsWith('/v1/locations/175yq-0/orders/')){
      assert.equal(init!.method,'GET');
      const id=path.split('/').pop()!;
      return Response.json({id,location_id:'175yq-0',created_by:'UberFixture',created_at:new Date().toISOString(),status:'new',
        customer:{first_name:'Private'},items:[{product_name:'Burger',quantity:1}],...orders[id]});
    }
    assert.equal(path,'/rest/v1/rpc/mealdeck_luton_market');
    const args=JSON.parse(String(init!.body));
    assert.deepEqual([args.p_op,args.p_actor,args.p_site],['record',null,'175yq-0']);
    recorded.push(args.p_arg);
    return Response.json(true);
  };
  const send=(order_id:string,secret='prod-fixture')=>{
    const body=JSON.stringify({resource_type:'order',event_type:'create',location_id:'175yq-0',order_id,id:'evt-'+order_id,created_at:new Date().toISOString()});
    return handleHubriseDeveloperRequest(new Request('https://mealdeck.co.uk/api/ops/hubrise?callback=production',{method:'POST',body,
      headers:{'X-HubRise-Hmac-SHA256':createHmac('sha256',secret).update(body).digest('hex')}}),prod);
  };
  assert.equal((await send('coll-1','wrong-secret')).status,403);
  for(const id of ['coll-1','coll-1','odd-1','else-1'])assert.equal((await send(id)).status,200);
  assert.deepEqual(recorded.map(r=>r.event),['evt-coll-1','evt-coll-1','evt-odd-1']);
  assert.equal(recorded[0].ticket.fulfilment,'collection');
  assert.equal(recorded[0].ticket.via,'callback');
  assert.equal(recorded[2].ticket.diagnostic,'service_ref_unmatched');
  assert.doesNotMatch(JSON.stringify(recorded[2]),/Private|Burger/);
  // The signed route only exists on the production origin with the production callback marker.
  const body='{}';
  const elsewhere=new Request('https://preview.example/api/ops/hubrise?callback=production',{method:'POST',body,
    headers:{'X-HubRise-Hmac-SHA256':createHmac('sha256','prod-fixture').update(body).digest('hex')}});
  assert.equal((await handleHubriseDeveloperRequest(elsewhere,prod)).status,503);
});

test('signed-in kitchen actions: health is owner-only, setup gaps are a calm state, recovery only reads the provider', async t=>{
  const {handleHubriseDeveloperRequest}=await import('../../src/lib/mealdeck-hubrise-developer.server.ts');
  const {approvals}=await import('./market.mjs');
  const approved=['signed-off','approved','enabled','true'].find(v=>approvals({MEALDECK_LUTON_MARKETPLACE_APPROVAL:v}).approval)!;
  const cook='20000000-0000-4000-8000-0000000000c1', boss='20000000-0000-4000-8000-0000000000b1';
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original});
  let user=cook;
  const calls:{path:string;method:string;args?:any}[]=[];
  globalThis.fetch=async (destination,init)=>{
    const url=new URL(String(destination)), method=init?.method??'GET';
    const args=url.pathname.startsWith('/rest/v1/rpc/')?JSON.parse(String(init!.body??'{}')):undefined;
    calls.push({path:url.host==='api.hubrise.com'?'hubrise'+url.pathname:url.pathname,method,args});
    if(url.pathname==='/auth/v1/user')return Response.json({id:user,email:'staff@example.org',email_confirmed_at:new Date().toISOString(),is_anonymous:false,factors:[]});
    if(url.pathname==='/rest/v1/rpc/mealdeck_ops_my_access')return Response.json([user===boss
      ?{tenant_id:env.MEALDECK_TENANT_ID,location_id:null,role:'owner',grant_permissions:[],deny_permissions:[]}
      :{tenant_id:env.MEALDECK_TENANT_ID,location_id:env.MEALDECK_LUTON_LOCATION_ID,role:'kitchen',grant_permissions:[],deny_permissions:[]}]);
    if(url.pathname==='/rest/v1/rpc/mealdeck_luton_market')return Response.json(args.p_op==='list'?[]:true);
    if(url.pathname==='/rest/v1/rpc/mealdeck_luton_hubrise_grant')return Response.json({phase:'disconnected',cipher:null});
    if(url.host==='api.hubrise.com'){
      assert.equal(method,'GET');
      const row={id:'missed-1',location_id:'175yq-0',created_by:'UberFixture',service_type:'delivery',service_type_ref:'UE-COURIER',
        status:'new',created_at:new Date(Date.now()-60000).toISOString(),items:[{product_name:'Burger',quantity:1}]};
      return Response.json(url.pathname.endsWith('/orders')?[row]:row);
    }
    throw Error('unexpected request '+url.href);
  };
  const post=(action:string,settings:Record<string,string|undefined>)=>handleHubriseDeveloperRequest(new Request('https://mealdeck.co.uk/api/ops/hubrise',{
    method:'POST',headers:{Origin:'https://mealdeck.co.uk','Content-Type':'application/json',Authorization:'Bearer fixture-token-fixture-token-0001'},
    body:JSON.stringify({tenantId:env.MEALDECK_TENANT_ID,locationId:env.MEALDECK_LUTON_LOCATION_ID,action})}),settings);

  // Nothing configured: kitchen screens get a calm "not set up" answer and no provider call.
  for(const action of ['market_list','market_recover']){
    const res=await post(action,env);
    assert.deepEqual([res.status,await res.json()],[200,{configured:false,reason:'not_configured'}]);
  }
  // Managed mode with complete settings but no approved grant: the kitchen is told it is not connected.
  const managed={...env,MEALDECK_HUBRISE_MANAGED_CONNECTION:'enabled',HUBRISE_PRODUCTION_CLIENT_ID:'prod-client',
    HUBRISE_PRODUCTION_CLIENT_SECRET:'prod-fixture',HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-0',MEALDECK_LUTON_MARKETPLACE_APPROVAL:approved,
    MEALDECK_UBER_EATS_BRIDGE_CLIENT:'UberFixture',MEALDECK_UBER_EATS_COURIER_REF:'UE-COURIER',MEALDECK_UBER_EATS_COLLECTION_REF:'UE-COLLECT'};
  assert.deepEqual(await (await post('market_list',managed)).json(),{configured:false,reason:'not_connected'});
  assert.equal(calls.some(c=>c.path.startsWith('hubrise')),false);
  // Kitchen staff cannot read connection health or start a connection.
  assert.equal((await post('market_health',managed)).status,403);
  assert.equal((await post('market_authorize',managed)).status,403);

  // The owner sees which settings are missing, by name only.
  user=boss;
  const health=await post('market_health',managed);
  assert.equal(health.status,200);
  const text=await health.text(), body=JSON.parse(text);
  assert.deepEqual(body.gaps.map((g:{name:string})=>g.name),['MEALDECK_HUBRISE_PRODUCTION_ADMIN_ID']);
  assert.deepEqual([body.grant,body.database,body.designatedOwner,body.writes,body.scope],['disconnected','ready',false,false,'orders read only']);
  assert.doesNotMatch(text,/prod-fixture|prod-client|UberFixture|UE-COURIER|only-a-fixture/);
  // An owner who is not the designated account still cannot start OAuth.
  assert.equal((await post('market_authorize',managed)).status,403);

  // With a readable connection, recovery lists and reads from the provider and records as the system.
  user=cook;calls.length=0;
  const legacy={...managed,MEALDECK_HUBRISE_MANAGED_CONNECTION:undefined,HUBRISE_LUTON_PRODUCTION_TOKEN:'test-only'};
  const swept=await post('market_recover',legacy);
  assert.equal(swept.status,200);
  assert.deepEqual([(await swept.json()).recorded],[1]);
  const provider=calls.filter(c=>c.path.startsWith('hubrise'));
  assert.deepEqual(provider.map(c=>c.method),['GET','GET']);
  const queue=calls.filter(c=>c.path.endsWith('mealdeck_luton_market')).map(c=>[c.args.p_op,c.args.p_actor]);
  assert.deepEqual(queue,[['list',cook],['record',null]]);
});
