// Server-only, owner-controlled Luton OAuth. No environment-token fallback in managed mode.
import {productionConnection} from './subscription.mjs';
import {marketSettings} from './market.mjs';
const oauth='https://manager.hubrise.com/oauth2/v1/';
export const PRODUCTION_REDIRECT='https://mealdeck.co.uk/api/ops/hubrise?oauth=production';
const bytes=new TextEncoder();
const encode=b=>btoa(String.fromCharCode(...new Uint8Array(b)));
const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const aad=bytes.encode('mealdeck:hubrise:production:175yq-0:v1');
const reply=(body,status=200)=>({body,status});
const failed=(reason,status=409)=>reply({error:true,reason},status);
async function key(secret) {
 const digest=await crypto.subtle.digest('SHA-256',bytes.encode('md-hubrise-production-v1:'+secret));
 return crypto.subtle.importKey('raw',digest,'AES-GCM',false,['encrypt','decrypt']);
}
async function seal(token,secret) {
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},await key(secret),bytes.encode(token));
 return encode(iv)+'.'+encode(cipher);
}
async function unseal(cipher,secret) {
 const [iv,data]=cipher.split('.').map(decode);
 return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad},await key(secret),data));
}
export function grantSettings(env) {
 const client=env.HUBRISE_PRODUCTION_CLIENT_ID?.trim(),secret=env.HUBRISE_PRODUCTION_CLIENT_SECRET?.trim();
 if(env.MEALDECK_HUBRISE_MANAGED_CONNECTION!=='enabled'||env.HUBRISE_LUTON_PRODUCTION_LOCATION!=='175yq-0'||
    !client||!secret||client===env.HUBRISE_DEV_CLIENT_ID?.trim()||secret===env.HUBRISE_DEV_CLIENT_SECRET?.trim()||
    env.HUBRISE_LUTON_PRODUCTION_TOKEN?.trim())return null;
 return {client,secret,site:'175yq-0'};
}
export async function managedToken(settings,store) {
 if(!settings)return null;
 const grant=await store('get',{});
 if(grant?.phase!=='connected'||typeof grant.cipher!=='string')return null;
 try{return await unseal(grant.cipher,settings.secret)}catch{return null}
}
async function revoke(settings,token,request) {
 try{
  const response=await request(oauth+'revoke',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(10000),
   headers:{Authorization:'Basic '+btoa(settings.client+':'+settings.secret),'Content-Type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({token}).toString()});
  return response.status===200;
 }catch{return false}
}
export async function productionGrant(input,settings,store,request=fetch) {
 if(!settings)return failed('managed_connection_unavailable',503);
 const {action}=input;
 if(action==='market_authorize'){
  const state=crypto.randomUUID();
  if(await store('begin',{state})!==true)return failed('connection_already_started');
  const params=new URLSearchParams({client_id:settings.client,scope:'location[orders.write]',redirect_uri:PRODUCTION_REDIRECT,
   state,country:'GB',account_name:'Meal Deck',location_name:'Luton'});
  return reply({url:oauth+'authorize?'+params,phase:'authorising'});
 }
 if(action==='market_connect'){
  const {state,code}=input;
  if(!state||typeof code!=='string'||!code||/\s/.test(code))return failed('invalid_approval',400);
  if(await store('claim',{state})!==true)return failed('invalid_approval');
  // An exchange is a one-use operation. Uncertain responses stay locked for owner/support reconciliation.
  let result;
  try{
   const response=await request(oauth+'token',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(10000),
    headers:{Authorization:'Basic '+btoa(settings.client+':'+settings.secret),'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
    body:new URLSearchParams({code}).toString()});
   if(response.status===400||response.status===401){
    await store('reset',{state});
    return failed('approval_rejected');
   }
   if(response.status!==200)return failed('exchange_uncertain',502);
   result=await response.json();
  }catch{return failed('exchange_uncertain',502)}
  const token=result?.access_token;
  if(typeof token!=='string'||!token||token.length>1024)return failed('exchange_uncertain',502);
  if(result.state!==state||result.account_id!=='175yq'||result.location_id!=='175yq-0'){
   if(await revoke(settings,token,request))await store('reset',{state});
   return failed('wrong_location');
  }
  // Read back the real token scope before making it accessible to the KDS.
  let verified=false;
  try {
   const res=await request('https://api.hubrise.com/v1/location',{method:'GET',redirect:'manual',
    signal:AbortSignal.timeout(3500),headers:{'X-Access-Token':token}});
   if(res.ok){
    const location=await res.json();
    verified=location?.id===settings.site&&location.account?.id==='175yq'&&location.account.currency==='GBP';
   }
  }catch{ /* Never activate an unverified grant. */ }
  if(!verified){
   if(await revoke(settings,token,request))await store('reset',{state});
   return failed('scope_unconfirmed',502);
  }
  // Save before registration. A read-back on every reconnect uses this grant,
  // not an expiring browser cookie. Staff cannot see the token.
  try {
   if(await store('save',{state,cipher:await seal(token,settings.secret)})!==true)return failed('exchange_uncertain',502);
  }catch{return failed('exchange_uncertain',502)}
  const resultConnection=await productionConnection({...settings,token},true,request);
  return reply({phase:'connected',...resultConnection});
 }
 if(action==='market_disconnect'){
  const grant=await store('revoke_claim',{});
  if(grant?.phase==='disconnected')return reply({phase:'disconnected'});
  if(grant?.phase!=='revoking'||typeof grant.cipher!=='string')return failed('disconnect_unavailable');
  let token;
  try{token=await unseal(grant.cipher,settings.secret)}catch{return failed('revoke_unconfirmed',502)}
  if(!await revoke(settings,token,request))return failed('revoke_unconfirmed',502);
  if(await store('revoked',{cipher:grant.cipher})!==true)return failed('revoke_unconfirmed',502);
  return reply({phase:'disconnected'});
 }
 const grant=await store('get',{});
 if(grant?.phase!=='connected')return reply({phase:grant?.phase??'disconnected'});
 if(action!=='market_check'&&action!=='market_register')return failed('unsupported_action');
 const token=await managedToken(settings,store);
 if(!token)return failed('connection_unreadable',503);
 return reply({phase:'connected',...await productionConnection({...settings,token},action==='market_register',request)});
}

// Owner control preflight. The callback receiver must be usable before the
// owner can authorise a grant or register a subscription. Revocation is an
// independent safety action and must remain available even if the queue fails.
export async function managedProductionAction(input,env,store,checkQueue,request=fetch) {
 const settings=grantSettings(env);
 if(!settings)return failed('managed_connection_unavailable',503);
 if(input.action==='market_disconnect')return productionGrant(input,settings,store,request);
 const cfg=marketSettings({...env,HUBRISE_LUTON_PRODUCTION_TOKEN:'managed-preflight'});
 let readiness='receiver_unconfigured';
 if(cfg){
  try{readiness=await checkQueue()===true?'ready':'receiver_unavailable'}
  catch{readiness='receiver_unavailable'}
 }
 if(input.action==='market_check'){
  const result=await productionGrant(input,settings,store,request);
  return {...result,body:{...result.body,receiverReadiness:readiness}};
 }
 if(!['market_authorize','market_connect','market_register'].includes(input.action))
  return failed('unsupported_action',400);
 if(readiness!=='ready')return failed(readiness,503);
 return productionGrant(input,settings,store,request);
}
