// Server only. Credentials are never read from a staff action or a callback.
import {kitchenTicket} from './protocol.mjs';
import {statusBody,matchesTime} from './timing.mjs';
import {allowed} from './actions.mjs';
const valid = value => typeof value==='string' && /^[a-z0-9-]{1,60}$/i.test(value);
const offline = {status:503,body:{error:true}};
const conflict = {status:409,body:{error:true}};
const ok = {status:200,body:{ok:true}};
const APPROVED='signed-off';
const closed=new Set(['cancelled','rejected','completed','delivery_failed']);
// Presence only. Never returns a setting value.
export function approvals(env) {
  return {approval:env.MEALDECK_LUTON_MARKETPLACE_APPROVAL===APPROVED,
    writes:env.MEALDECK_LUTON_MARKETPLACE_WRITES===APPROVED,
    autoAccept:env.MEALDECK_JUST_EAT_AUTO_ACCEPT===APPROVED,
    deliverooWrites:env.MEALDECK_DELIVEROO_WRITES===APPROVED};
}
export function marketSettings(env) {
  const site=env.HUBRISE_LUTON_PRODUCTION_LOCATION;
  const secret=env.HUBRISE_PRODUCTION_CLIENT_SECRET;
  const token=env.HUBRISE_LUTON_PRODUCTION_TOKEN;
  if(env.MEALDECK_LUTON_MARKETPLACE_APPROVAL!==APPROVED ||
    site!=='175yq-0'||!secret?.trim()||!token?.trim()||secret.trim()===env.HUBRISE_DEV_CLIENT_SECRET?.trim())return null;
  const sources=new Map();
  for(const [key,name] of [['UBER_EATS','Uber Eats'],['JUST_EAT','Just Eat'],['DELIVEROO','Deliveroo']]){
    const client=env['MEALDECK_'+key+'_BRIDGE_CLIENT'];
    const service=env['MEALDECK_'+key+'_COURIER_REF'];
    // Customer collection is commissioned for Uber Eats only, from its own exact ref.
    const collection=key==='UBER_EATS'?env.MEALDECK_UBER_EATS_COLLECTION_REF:undefined;
    if(!client&&!service&&!collection)continue;
    // Verified Luton evidence: Uber Eats delivery orders arrive with no service ref.
    // Only Uber Eats may run without a courier ref, and then only a null ref matches.
    const refless=key==='UBER_EATS'&&!service;
    if(!client||(!service&&!refless)||client==='Developer Tools'||sources.has(client)||(collection&&collection===service))return null;
    // Verified bridge rk6jj at 175yq-0: the Takeaway ref code is blank. Uber Eats only, and only
    // while no collection ref is configured; an explicit ref always takes precedence.
    const collectionRefless=key==='UBER_EATS'&&!collection;
    sources.set(client,{name,...(service?{service}:{}),...(refless?{refless:true}:{}),
      ...(collection?{collection}:{}),...(collectionRefless?{collectionRefless:true}:{})});
  }
  if(!sources.size)return null;
  return {site,secret,token,sources,
    deliverooWrite:env.MEALDECK_DELIVEROO_WRITES===APPROVED,
    autoAccept:env.MEALDECK_JUST_EAT_AUTO_ACCEPT===APPROVED,
    write:env.MEALDECK_LUTON_MARKETPLACE_WRITES===APPROVED};
}

export function marketplaceTicket(row,cfg) {
  const source=cfg.sources.get(row?.created_by);
  if(!source||row.location_id!==cfg.site||row.created_by==='Developer Tools')return null;
  // Exact configured refs only. Restaurant delivery, eat-in and unknown mappings stay outside this feed.
  const courier=!!source.service&&row.service_type==='delivery'&&row.service_type_ref===source.service;
  // Exact observed tuple: delivery, null service ref, channel equal to the platform name.
  // The order is real kitchen work, but who delivers it is not stated, so it is never assumed.
  const unconfirmed=!courier&&source.refless===true&&row.service_type==='delivery'&&
    row.service_type_ref===null&&row.channel===source.name;
  // Collection: the exact configured ref, or, only when none is configured, the exact
  // null-ref tuple with channel equal to the platform name. Decided by service type, never by ref alone.
  const collection=!courier&&!unconfirmed&&row.service_type==='collection'&&(source.collection?
    row.service_type_ref===source.collection:
    source.collectionRefless===true&&row.service_type_ref===null&&row.channel===source.name);
  if(!courier&&!collection&&!unconfirmed)return null;
  const ticket=kitchenTicket(row,source.name,true);
  if(!ticket)return null;
  if(courier)ticket.carrier=source.name+' courier';
  else if(unconfirmed){ticket.carrier='';ticket.courierManaged=false;ticket.courier='unconfirmed';}
  else {ticket.carrier='';ticket.courierManaged=false;ticket.fulfilment='collection';}
  return ticket;
}

// An order from a verified source that matches no configured service is never
// prepared, printed or guessed. It is kept as a content-free diagnostic so the
// kitchen can find it on the platform tablet and the owner can fix the mapping.
export function sourceOrder(row,cfg) {
  const source=cfg.sources.get(row?.created_by);
  if(!source||row.location_id!==cfg.site||row.created_by==='Developer Tools')return null;
  const ticket=marketplaceTicket(row,cfg);
  if(ticket)return ticket;
  const base=kitchenTicket(row,source.name,true);
  if(!base)return null;
  const diagnostic=!['delivery','collection'].includes(row.service_type)?'service_type_unsupported':
    row.service_type==='collection'&&!source.collection&&!source.collectionRefless?'collection_not_configured':'service_ref_unmatched';
  return {id:base.id,status:base.status,created:base.created,channel:base.channel,ref:base.ref,
    collection:base.collection,service:base.service,serviceRef:base.details.serviceRef.slice(0,60),
    due:base.due,items:[],totals:[],readOnly:true,diagnostic};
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
  const ticket=sourceOrder(row,cfg);
  if(!ticket||(!ticket.diagnostic && !ticket.items.length && !closed.has(ticket.status)))return offline;
  if(e.new_state?.status==='cancelled' && ticket.status!=='cancelled')return offline;
  await store('record',{event:e.id,at:e.created_at,ticket:{...ticket,via:'callback',seen:new Date().toISOString()}});
  if(ticket.diagnostic||!canWrite(cfg,ticket))return ok;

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
  // Reads are always allowed. A provider write needs the separate write approval.
  if(body&&!cfg.write)return null;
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
  // Collection status writes are not commissioned. Diagnostics are never written.
  return cfg.write && !ticket.diagnostic && ticket.fulfilment!=='collection' && ticket.courier!=='unconfirmed' && (ticket.channel!=='Deliveroo' || cfg.deliverooWrite===true);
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

// ---- Missed-order recovery (read only) ----------------------------------
// Compares the provider's last 24 hours for each verified source with the
// local queue. It only reads from HubRise, never changes a provider status,
// never creates a ticket for an order that is already closed, and never
// reopens a ticket the kitchen has seen closed.
export const RECOVERY_WINDOW_MS=86400000, RECOVERY_PAGES=5, RECOVERY_BATCH=10;
// An open order found late is historical when its due time passed more than
// 45 minutes ago or, without a due time, when it is older than 90 minutes.
export function historical(ticket,now=Date.now()) {
  const due=Date.parse(ticket.due);
  return Number.isFinite(due) ? due<now-2700000 : !(Date.parse(ticket.created)>=now-5400000);
}
export async function recover(cfg,stores,transport=fetch,now=Date.now()) {
  if(!cfg)return offline;
  if(cfg.loadToken){
    const token=await cfg.loadToken();
    if(!token)return offline;
    cfg={...cfg,token};
  }
  const local=await stores.list('list',{});
  if(!Array.isArray(local))return offline;
  const known=new Map(local.map(t=>[t.id,t]));
  const unavailable={status:502,body:{error:true,reason:'provider_unavailable'}};
  const summary={checked:0,recorded:0,historical:0,diagnostics:0,closedSkipped:0,reopenedIgnored:0,incomplete:false};
  const rows=new Map();
  for(const client of cfg.sources.keys()){
    const url=new URL('https://api.hubrise.com/v1/locations/'+cfg.site+'/orders');
    url.searchParams.set('after',new Date(now-RECOVERY_WINDOW_MS).toISOString());
    url.searchParams.set('created_by',client);
    let more=true;
    for(let page=0;more&&page<RECOVERY_PAGES;page++){
      let res;
      try{
        res=await transport(url.href,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(6000),
          headers:{'X-Access-Token':cfg.token}});
      }catch{return unavailable}
      if(!res.ok)return unavailable;
      const list=await res.json().catch(()=>null);
      if(!Array.isArray(list))return unavailable;
      // The filter is re-checked locally: another client or location is never admitted.
      for(const row of list)if(row?.created_by===client&&row.location_id===cfg.site&&valid(row.id))rows.set(row.id,row);
      const cursor=res.headers.get('x-cursor-next');
      if(cursor)url.searchParams.set('cursor',cursor);else more=false;
    }
    if(more)summary.incomplete=true;
  }
  const skip=(ticket,prev)=>{
    if(prev&&prev.status===ticket.status&&(prev.diagnostic??'')===(ticket.diagnostic??''))return 'same';
    if(closed.has(ticket.status)&&(!prev||closed.has(prev.status)))return 'closed';
    if(prev&&closed.has(prev.status))return 'reopened';
    return '';
  };
  let budget=RECOVERY_BATCH;
  for(const row of [...rows.values()].sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)))){
    summary.checked++;
    const listed=sourceOrder(row,cfg), prev=listed&&known.get(listed.id);
    if(!listed){summary.incomplete=true;continue}
    const reason=skip(listed,prev);
    if(reason==='closed')summary.closedSkipped++;
    if(reason==='reopened')summary.reopenedIgnored++;
    if(reason)continue;
    if(budget--<=0){summary.incomplete=true;continue}
    // The stored ticket always comes from a fresh single-order read.
    let fresh=null;
    try{fresh=await remote(cfg,listed.id,transport)}catch{/* counted below */}
    const ticket=fresh&&fresh.created_by===row.created_by?sourceOrder(fresh,cfg):null;
    if(!ticket||(!ticket.diagnostic&&!ticket.items.length&&!closed.has(ticket.status))){summary.incomplete=true;continue}
    const again=skip(ticket,prev);
    if(again==='closed')summary.closedSkipped++;
    if(again==='reopened')summary.reopenedIgnored++;
    if(again)continue;
    const old=!closed.has(ticket.status)&&!ticket.diagnostic&&historical(ticket,now);
    // One event per order state: repeated sweeps and other screens cannot duplicate it.
    const event='recovery-'+ticket.id+'-'+ticket.status+(ticket.diagnostic?'-d':old?'-h':'');
    const stored={...ticket,via:'recovery',recovered:true,seen:new Date(now).toISOString(),...(old?{historical:true}:{})};
    if(await stores.record('record',{event,at:new Date(now).toISOString(),ticket:stored})!==true)continue;
    summary.recorded++;
    if(ticket.diagnostic)summary.diagnostics++;
    if(old)summary.historical++;
  }
  return {status:200,body:{ok:true,...summary}};
}
