// Only called with a sealed Luton developer session and an approved administrator.
const endpoint = 'https://api.hubrise.com/v1/callback';
const target = 'https://mealdeck.co.uk/api/ops/hubrise?callback=developer';

export async function subscription(token, register, request=fetch) {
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
