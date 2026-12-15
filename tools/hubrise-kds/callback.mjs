import {account,location} from './protocol.mjs';

const valid = value => typeof value === 'string' && /^[a-z0-9-]{1,60}$/i.test(value);
export async function callback(request, secret, save, now=Date.now()) {
  if (!secret) return 503;
  const hex = request.headers.get('X-HubRise-Hmac-SHA256');
  if (!hex || !/^[a-f0-9]{64}$/i.test(hex)) return 401;
  const reader = request.body?.getReader();
  if (!reader) return 400;
  const raw = new Uint8Array(256*1024);
  let size = 0;
  for (;;) {
    const {done,value} = await reader.read();
    if (done) break;
    if (size + value.length > raw.length) {
      await reader.cancel();
      return 413;
    }
    raw.set(value,size);
    size += value.length;
  }
  const payload = raw.subarray(0,size);
  const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),
    {name:'HMAC',hash:'SHA-256'},false,['verify']);
  const signature = Uint8Array.from(hex.match(/../g), pair=>parseInt(pair,16));
  if (!await crypto.subtle.verify('HMAC',key,signature,payload)) return 401;
  let event;
  try { event = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload)); }
  catch { return 400; }
  if (event?.location_id !== location || (event.account_id !== undefined && event.account_id !== account)
    || event.resource_type !== 'order' || !['create','update'].includes(event.event_type)
    || !valid(event.id) || !valid(event.order_id)) return 422;
  const age = now - Date.parse(event.created_at);
  if (typeof event.created_at !== 'string' || !Number.isFinite(age) || age < -120000 || age > 3600000) return 422;
  // A notification is evidence only. Never update a ticket, print or dispatch from it.
  try {
    await save({event_id:event.id,order_id:event.order_id,cancelled:event.new_state?.status==='cancelled'});
    return 204;
  } catch { return 503; }
}
