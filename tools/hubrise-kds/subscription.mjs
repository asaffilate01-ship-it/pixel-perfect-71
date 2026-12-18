// Only called with a sealed Luton developer session and an approved administrator.
const endpoint = 'https://api.hubrise.com/v1/callback';
const developerTarget = 'https://mealdeck.co.uk/api/ops/hubrise?callback=developer';

export async function subscription(token, register, request=fetch) {
  return inspectSubscription(token,register,request,developerTarget);
}

async function inspectSubscription(token,register,request,target) {
  async function call(method) {
    return request(endpoint, {
      method, redirect:'manual', signal:AbortSignal.timeout(5000),
      headers:{'X-Access-Token':token,'Content-Type':'application/json'},
      body:method==='POST'?JSON.stringify({url:target,events:{order:['create','update']}}):undefined,
    });
  }
  async function check() {
    const res=await call('GET');
    if(!res.ok) return 'unknown';
    const data=await res.json();
    const events=data?.events;
    if(!events || typeof events!=='object'||Array.isArray(events))return 'unknown';
    const keys=Object.keys(events);
    if(data.url===null && !keys.length)return 'absent';
    if(data.url===target && keys.length===1 && Array.isArray(events.order) &&
      events.order.length===2 && events.order.includes('create') && events.order.includes('update'))
      return 'registered';
    return 'conflict';
  }
  try {
    const current=await check();
    if(!register || current!=='absent')return current;
    // HubRise uses replacement semantics. No automated retries on uncertainty.
    try { await call('POST'); } catch { /* read back before reporting */ }
    return await check()==='registered'?'registered':'unknown';
  } catch { return 'unknown'; }
}

// Production registration uses the server's location token, never a staff cookie.
export async function productionConnection(cfg, register, request=fetch) {
  if(cfg?.site!=='175yq-0'||!cfg.token)return {subscription:'unknown'};
  try {
    const res=await request('https://api.hubrise.com/v1/location',{
      method:'GET',redirect:'manual',signal:AbortSignal.timeout(3500),
      headers:{'X-Access-Token':cfg.token}
    });
    if(!res.ok)return {subscription:'unknown'};
    const location=await res.json();
    if(location?.id!==cfg.site || location.account?.id!=='175yq'||location.account.currency!=='GBP')return {subscription:'conflict'};
    const resources={account_id:location.account.id,location_id:location.id};
    for(const [key,value] of [['account_name',location.account.name],['location_name',location.name],
      ['catalog_id',location.catalog_id??location.catalog?.id],['catalog_name',location.catalog?.name],
      ['customer_list_id',location.customer_list_id??location.customer_list?.id],['customer_list_name',location.customer_list?.name]]){
      if(typeof value==='string'&&value.length<=100)resources[key]=value.replace(/[\p{Cc}\p{Cf}]/gu,' ');
    }
    return {resources,subscription:await inspectSubscription(cfg.token,register,request,'https://mealdeck.co.uk/api/ops/hubrise?callback=production')};
  } catch { return {subscription:'unknown'}; }
}
export async function productionSubscription(cfg, register, request=fetch) {
  return (await productionConnection(cfg,register,request)).subscription;
}
