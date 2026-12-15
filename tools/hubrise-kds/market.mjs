// Server only. Credentials are never read from a staff action or a callback.
import {location,kitchenTicket} from './protocol.mjs';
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
    !valid(site)||site===location||!secret||!token||secret===env.HUBRISE_DEV_CLIENT_SECRET)return null;
  const sources=new Map();
  for(const [key,name] of [['UBER_EATS','Uber Eats'],['JUST_EAT','Just Eat']]){
    const client=env['MEALDECK_'+key+'_BRIDGE_CLIENT'];
    const service=env['MEALDECK_'+key+'_COURIER_REF'];
    if(!client&&!service)continue;
    if(!client||!service||client==='Developer Tools'||sources.has(client))return null;
    sources.set(client,{name,service});
  }
  if(!sources.size)return null;
  return {site,secret,token,sources,write:env.MEALDECK_LUTON_MARKETPLACE_WRITES==='signed-off'};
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

export async function ingest(request,cfg,store) {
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
  const row=e.new_state;
  if(!valid(e.id)||!valid(e.order_id)||!row||row.id!==e.order_id||
      !Number.isFinite(Date.parse(e.created_at))||e.location_id!==cfg.site||row.location_id!==cfg.site)return offline;
  if(!cfg.sources.has(row.created_by))return ok;
  if(row.service_type!=="delivery" || row.service_type_ref!==cfg.sources.get(row.created_by).service)return ok;
  const ticket=marketplaceTicket(row,cfg);
  if(!ticket)return offline;
  // Acknowledge only after the transaction commits. Never store the raw payload.
  await store('record', {event:e.id,at:e.created_at,ticket});
  return ok;
}

export function steps(ticket) {
  if(ticket.pending||ticket.conflict)return [];
  // Just Eat's EPOS receipt is a one-shot decision. No post-accept cancellation button.
  return allowed({...ticket,courierManaged:true}).filter(to=>ticket.channel!=='Just Eat'||to!=='cancelled');
}
export async function marketAction(input,cfg,store,request=fetch) {
  if(!cfg)return offline;
  if(input.action==='market_list'){
    const tickets=await store('list',{});
    if(!Array.isArray(tickets))return offline;
    return {status:200,body:{orders:tickets.map(t=>({...t,steps:cfg.write?steps(t):[]})),write:cfg.write}};
  }
  const {id,from,to}=input;
  if(input.action!=='market_update'||!cfg.write||!valid(id))return conflict;
  const url='https://api.hubrise.com/v1/locations/'+cfg.site+'/orders/'+id;
  async function call(method){
    const res=await request(url,{method,redirect:'manual',signal:AbortSignal.timeout(6500),
      headers:{'X-Access-Token':cfg.token,'Content-Type':'application/json'},
      ...(method==='PATCH'?{body:JSON.stringify({status:to})}:{})});
    if(!res.ok)return null;
    return marketplaceTicket(await res.json(),cfg);
  }
  const current=await call('GET');
  if(!current||current.id!==id||current.status!==from||!steps(current).includes(to))return conflict;
  if(await store('reserve',{id,from,to,channel:current.channel})!==true)return conflict;
  // Do not retry a possibly successful mutation. Only the signed callback clears the reservation.
  const changed=await call('PATCH');
  return changed?.id===id&&changed.status===to&&changed.channel===current.channel?ok:offline;
}
