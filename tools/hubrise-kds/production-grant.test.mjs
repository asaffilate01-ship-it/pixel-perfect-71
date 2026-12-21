import {test} from 'node:test';
import assert from 'node:assert/strict';
import {grantSettings,productionGrant,managedToken,PRODUCTION_REDIRECT} from './production-grant.mjs';
import {orderDetails} from './order-details.mjs';
const env={MEALDECK_HUBRISE_MANAGED_CONNECTION:'enabled',HUBRISE_PRODUCTION_CLIENT_ID:'production-client',
 HUBRISE_PRODUCTION_CLIENT_SECRET:'fixture-only-secret',HUBRISE_DEV_CLIENT_ID:'developer',
 HUBRISE_DEV_CLIENT_SECRET:'other-secret',HUBRISE_LUTON_PRODUCTION_LOCATION:'175yq-0'};
const settings=grantSettings(env);
function fixture(){
 let record={phase:'disconnected'};
 const store=async(op,arg)=>{
  if(op==='get')return {...record};
  if(op==='begin'&&record.phase==='disconnected'){record={...arg,phase:'authorising'};return true}
  if(op==='claim'&&record.phase==='authorising'&&record.state===arg.state){record.phase='exchanging';return true}
  if(op==='save'&&record.phase==='exchanging'&&record.state===arg.state){record={phase:'connected',cipher:arg.cipher};return true}
  if(op==='reset'&&record.phase==='exchanging'){record={phase:'disconnected'};return true}
  if(op==='revoke_claim'&&record.phase==='connected'){record.phase='revoking';return {...record}}
  if(op==='revoked'&&record.phase==='revoking'&&record.cipher===arg.cipher){record={phase:'disconnected'};return true}
  return false;
 };
 return {store,get:()=>record};
}
const loc={id:'175yq-0',account:{id:'175yq',currency:'GBP'}};
test('managed connection is opt-in and cannot overwrite a legacy grant or share developer credentials',()=>{
 for(const e of [{},{...env,HUBRISE_LUTON_PRODUCTION_TOKEN:'old'},{...env,HUBRISE_PRODUCTION_CLIENT_ID:'developer'},
  {...env,HUBRISE_LUTON_PRODUCTION_LOCATION:'1jrrr-0'},{...env,HUBRISE_PRODUCTION_CLIENT_SECRET:'other-secret'}])assert.equal(grantSettings(e),null);
 assert.ok(settings);
});
test('production browser approval persists scoped encrypted grant, registers automatically and revokes exactly that grant',async()=>{
 const {store,get}=fixture();
 const initial=await productionGrant({action:'market_authorize'},settings,store,assert.fail);
 const url=new URL(initial.body.url),state=url.searchParams.get('state');
 assert.equal(url.searchParams.get('redirect_uri'),PRODUCTION_REDIRECT);
 // Read-only until provider writes are separately approved.
 assert.equal(url.searchParams.get('scope'),'location[orders.read]');
 assert.equal(grantSettings({...env,MEALDECK_LUTON_MARKETPLACE_WRITES:'yes'}).scope,'location[orders.read]');
 assert.equal((await productionGrant({action:'market_connect',state:'stale',code:'test'},settings,store,assert.fail)).status,409);
 let callback={url:null,events:{}};
 const calls=[];
 const request=async(url,{method,headers,body,redirect})=>{
  calls.push(method+' '+url.split('/').at(-1));assert.equal(redirect,'manual');
  if(url.endsWith('/token')){assert.equal(body,'code=test');return Response.json({state,access_token:'private-token',account_id:'175yq',location_id:'175yq-0'})}
  if(url.endsWith('/revoke')){assert.equal(body,'token=private-token');return new Response(null,{status:200})}
  assert.equal(headers['X-Access-Token'],'private-token');
  if(url.endsWith('/location'))return Response.json(loc);
  if(method==='POST')callback=JSON.parse(body);
  return Response.json(callback);
 };
 const result=await productionGrant({action:'market_connect',state,code:'test'},settings,store,request);
 assert.equal(result.body.subscription,'registered');
 assert.equal(result.body.phase,'connected');assert.equal(get().phase,'connected');
 assert.doesNotMatch(JSON.stringify(result),/private-token/);
 assert.doesNotMatch(get().cipher,/private-token/);
 assert.equal(await managedToken(settings,store),'private-token');
 assert.equal(await managedToken({...settings,secret:'rotated'},store),null);
 assert.deepEqual(calls,['POST token','GET location','GET location','GET callback','POST callback','GET callback']);
 assert.equal((await productionGrant({action:'market_authorize'},settings,store,assert.fail)).status,409);
 const disconnected=await productionGrant({action:'market_disconnect'},settings,store,request);
 assert.deepEqual(disconnected.body,{phase:'disconnected'});
 assert.equal(await managedToken(settings,store),null);
 assert.equal(calls.at(-1),'POST revoke');
});
test('wrong location and unreadable scope never expose a token to KDS',async()=>{
 for(const wrong of ['exchange','scope']){
  const {store,get}=fixture();
  const auth=await productionGrant({action:'market_authorize'},settings,store,assert.fail);
  const state=new URL(auth.body.url).searchParams.get('state');
  let revoked=0;
  const result=await productionGrant({action:'market_connect',state,code:'test'},settings,store,async url=>{
   if(url.endsWith('/token'))return Response.json({state,access_token:'private-token',account_id:'175yq',location_id:wrong==='exchange'?'other':'175yq-0'});
   if(url.endsWith('/location'))return Response.json({...loc,id:'other'});
   if(url.endsWith('/revoke')){revoked++;return new Response(null,{status:200})}
   assert.fail();
  });
  assert.equal(revoked,1);assert.equal(result.status>=400,true);assert.equal(get().phase,'disconnected');
  assert.equal(await managedToken(settings,store),null);
 }
});
test('uncertain exchange cannot be replayed, uncertainty in revocation keeps KDS offline',async()=>{
 let f=fixture(),auth=await productionGrant({action:'market_authorize'},settings,f.store,assert.fail);
 let state=new URL(auth.body.url).searchParams.get('state');
 await productionGrant({action:'market_connect',state,code:'test'},settings,f.store,async()=>{throw Error()});
 assert.equal(f.get().phase,'exchanging');assert.equal((await productionGrant({action:'market_connect',state,code:'test'},settings,f.store,assert.fail)).status,409);
 f=fixture();auth=await productionGrant({action:'market_authorize'},settings,f.store,assert.fail);
 state=new URL(auth.body.url).searchParams.get('state');
 await productionGrant({action:'market_connect',state,code:'test'},settings,f.store,async url=>
  url.endsWith('/token')?Response.json({state,access_token:'private',account_id:'175yq',location_id:'175yq-0'}):
  url.endsWith('/location')?Response.json(loc):Response.json({url:'https://other.invalid',events:{order:['create']}}));
 assert.equal(f.get().phase,'connected');
 const grant=await productionGrant({action:'market_disconnect'},settings,f.store,async()=>new Response(null,{status:503}));
 assert.equal(grant.body.reason,'revoke_unconfirmed');assert.equal(f.get().phase,'revoking');assert.equal(await managedToken(settings,f.store),null);
});
test('documented nested customer ID is authoritative, never infer identity from contact details or inconsistent IDs',()=>{
 for(const row of [{customer:{first_name:'Same',phone:'same'}},{customer:{id:null},customer_id:'legacy'},
  {customer:{id:'a1'},customer_id:'b2'},{customer:{id:'a1',anonymised:true}},{customer:{id:'a@b'}}]){
  assert.equal(orderDetails(row).customerId,null);
  assert.equal(orderDetails(row).customerIdentitySource,null);
 }
 const customer=orderDetails({customer:{id:'a1',email:'private@example.org'}});
 assert.equal(customer.customerId,'a1');assert.equal(customer.customerIdentitySource,'hubrise-order-customer');
 assert.doesNotMatch(JSON.stringify(customer),/private@example.org/);
 assert.equal(orderDetails({customer_id:'a1'}).customerIdentitySource,null);
});
