// Server only. Credentials are never read from a staff action or a callback.
import {kitchenTicket} from './protocol.mjs';
import {statusBody,matchesTime} from './timing.mjs';
import {allowed} from './actions.mjs';
const valid = value => typeof value==='string' && /^[a-z0-9-]{1,60}$/i.test(value);
const offline = {status:503,body:{error:true}};
const conflict = {status:409,body:{error:true}};
const ok = {status:200,body:{ok:true}};
export function marketSettings(env) {
  const site=env.HUBRISE_LUTON_PRODUCTION_LOCATION;
  const secret=env.HUBRISE_PRODUCTION_CLIENT_SECRET;
  const token=env.HUBRISE_LUTON_PRODUCTION_TOKEN;
  if(env.MEALDECK_LUTON_MARKETPLACE_APPROVAL!=='signed-off' ||
    site!=='175yq-0'||!secret?.trim()||!token?.trim()||secret.trim()===env.HUBRISE_DEV_CLIENT_SECRET?.trim())return null;
  const sources=new Map();
  for(const [key,name] of [['UBER_EATS','Uber Eats'],['JUST_EAT','Just Eat'],['DELIVEROO','Deliveroo']]){
    const client=env['MEALDECK_'+key+'_BRIDGE_CLIENT'];
    const service=env['MEALDECK_'+key+'_COURIER_REF'];
    if(!client&&!service)continue;
    if(!client||!service||client==='Developer Tools'||sources.has(client))return null;
    sources.set(client,{name,service});
  }
  if(!sources.size)return null;
  return {site,secret,token,sources,
    deliverooWrite:env.MEALDECK_DELIVEROO_WRITES==='signed-off',
    autoAccept:env.MEALDECK_JUST_EAT_AUTO_ACCEPT==='signed-off',
    write:env.MEALDECK_LUTON_MARKETPLACE_WRITES==='signed-off'};
}

export function marketplaceTicket(row,cfg) {
  const source=cfg.sources.get(row?.created_by);
  if(!source||row.location_id!==cfg.site||row.created_by==='Developer Tools'||
     row.service_type!=='delivery'||row.service_type_ref!==source.service)return null;
  const ticket=kitchenTicket(row,source.name,true);
  if(!ticket)return null;
  // Restaurant fulfilment, collection and unknown courier mappings stay outside this feed.
  ticket.carrier=source.name+' courier';
  return ticket;
}

async function authentic(bytes,hex,secret) {
  if(!/^[0-9a-f]{64}$/i.test(hex??''))return false;
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),
    {name:'HMAC',hash:'SHA-256'},false,['verify']);
  return crypto.subtle.verify('HMAC',key,Uint8Array.from(hex.match(/../g),x=>parseInt(x,16)),bytes);
}

export async function ingest(request,cfg,store,transport=fetch) {
  if(!cfg||!request.body||request.method!=='POST')return offline;
  const reader=request.body.getReader(), buffer=new Uint8Array(524288);
  let size=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    if(size+value.length>buffer.length){await reader.cancel();return {status:413,body:{error:true}}}
    buffer.set(value,size);size+=value.length;
  }
  const bytes=buffer.subarray(0,size);
  if(!await authentic(bytes,request.headers.get('X-HubRise-Hmac-SHA256'),cfg.secret))
    return {status:403,body:{error:true}};
  let e;
  try{e=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{return offline}
  if(!e||e.resource_type!=='order'||!['create','update'].includes(e.event_type))return ok;
  const age=Date.now()-Date.parse(e.created_at);
  if(!valid(e.id)||!valid(e.order_id)||e.location_id!==cfg.site||
     (e.account_id!==undefined && e.account_id!=='175yq')||
     (e.new_state?.id!==undefined && e.new_state.id!==e.order_id)||
     !Number.isFinite(age)||age < -120000||age > 3600000)return {status:422,body:{error:true}};

  // Never access managed grant storage for a counterfeit or out-of-scope event.
  if(cfg.loadToken){
    const token=await cfg.loadToken();
    if(!token)return offline;
    cfg={...cfg,token};
  }
  // Notifications can be partial or out of order. Read just the signed order ID.
  const row=await remote(cfg,e.order_id,transport);
  if(!row)return offline;
  if(!cfg.sources.has(row.created_by))return ok;
  if(row.service_type!=='delivery'||row.service_type_ref!==cfg.sources.get(row.created_by).service)return ok;
  const ticket=marketplaceTicket(row,cfg);
  if(!ticket||(!ticket.items.length && !['cancelled','rejected','delivery_failed','completed'].includes(ticket.status)))return offline;
  if(e.new_state?.status==='cancelled' && ticket.status!=='cancelled')return offline;
  await store('record',{event:e.id,at:e.created_at,ticket});
  if(!canWrite(cfg,ticket))return ok;

  // Each transition has its own database reservation. Never reuse a stale
  // callback to accept an order whose current status has already advanced.
  let current=ticket;
  if(current.status==='new'){
    current=await transition(cfg,store,transport,current,{status:'received'},true);
    if(!current)return offline;
  }
  if(current.status==='received' && current.channel==='Just Eat' && cfg.autoAccept){
    const fresh=marketplaceTicket(await remote(cfg,current.id,transport),cfg);
    if(!fresh||fresh.channel!==current.channel)return offline;
    if(fresh.status!=='received')return ok;
    const body=statusBody(fresh,'accepted');
    // Missing or overdue slots require kitchen input.
    if(body.confirmed_time && !await transition(cfg,store,transport,fresh,body,true))return offline;
  }
  return ok;
}

async function remote(cfg,id,transport,body){
  const url='https://api.hubrise.com/v1/locations/'+cfg.site+'/orders/'+id;
  const res=await transport(url,{method:body?'PATCH':'GET',redirect:'manual',
    signal:AbortSignal.timeout(3200),
    headers:{'X-Access-Token':cfg.token,'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{})});
  if(!res.ok)return null;
  const row=await res.json();
  return row?.id===id && row.location_id===cfg.site ? row : null;
}

async function transition(cfg,store,transport,current,body,automatic){
  const claim={id:current.id,channel:current.channel,from:current.status,to:body.status};
  if(await store(automatic?'claim':'reserve',claim)!==true)return null;
  // If a write timed out the reservation stays held. Never blindly resend.
  const changed=marketplaceTicket(await remote(cfg,current.id,transport,body),cfg);
  if(!changed||changed.channel!==claim.channel||changed.status!==claim.to||
      !matchesTime(body,changed))return null;
  // HubRise may not echo changes from this same client. A concurrent external
  // cancellation must win over a late successful PATCH response.
  return await store('settle',{...claim,confirmed:changed.confirmed})===true ? changed : null;
}

// Deliveroo can treat received as an irreversible acceptance. Enable writes
// only after checking that the bridge uses accepted as its success trigger.
function canWrite(cfg,ticket) {
  return cfg.write && (ticket.channel!=='Deliveroo' || cfg.deliverooWrite===true);
}

export function steps(ticket) {
  if(ticket.pending||ticket.conflict)return [];
  // Just Eat's EPOS receipt is a one-shot decision. No post-accept cancellation button.
  return allowed({...ticket,courierManaged:true}).filter(to=>to!=='cancelled'||!['Just Eat','Deliveroo'].includes(ticket.channel));
}
export async function marketAction(input,cfg,store,request=fetch) {
  if(!cfg)return offline;
  if(input.action==='market_list'){
    const tickets=await store('list',{});
    if(!Array.isArray(tickets))return offline;
    return {status:200,body:{orders:tickets.map(t=>({...t,steps:canWrite(cfg,t)?steps(t):[]})),write:cfg.write}};
  }
  const {id,from,to}=input;
  if(input.action!=='market_update'||!cfg.write||!valid(id))return conflict;
  const current=marketplaceTicket(await remote(cfg,id,request),cfg);
  if(!current||!canWrite(cfg,current)||current.status!==from||!steps(current).includes(to))return conflict;
  const body=statusBody(current,to,input.minutes);
  if(!body || (to==='accepted' && !body.confirmed_time))return conflict;
  return await transition(cfg,store,request,current,body,false) ? ok : conflict;
}
