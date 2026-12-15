import {developerTotals} from "../../src/lib/luton-vat.mjs";
export const account = '1jrrr', location = '1jrrr-0';
export const oauth = 'https://manager.hubrise.com/oauth2/v1/';
export const endpoint = 'https://api.hubrise.com/v1/locations/' + location + '/orders';
const statuses = new Set(['new','received','accepted','in_preparation','awaiting_shipment',
  'awaiting_collection','in_delivery','completed','cancelled','rejected','delivery_failed']);
const label = s => typeof s === 'string' ? s.slice(0,120) : '';

export function project(row, creator='Developer Tools') {
  if (row?.location_id !== location || row.created_by !== creator ||
      typeof row.id !== 'string' || !/^[a-z0-9-]{1,60}$/i.test(row.id) ||
      !statuses.has(row.status) || !Number.isFinite(Date.parse(row.created_at))) return null;
  const items = (Array.isArray(row.items) ? row.items : []).filter(i=>i && !i.deleted).map(i=>{
    const options = (Array.isArray(i.options)?i.options:[]).filter(o=>o && !o.deleted)
      .map(o=>label(o.name)).filter(Boolean);
    return [Number(i.quantity) + ' × ' + (label(i.product_name)||'Unknown product'),
      label(i.sku_name), ...options].filter(Boolean).join(' · ');
  });
  return {id:row.id, status:row.status, created:new Date(row.created_at).toISOString(),
    channel:label(row.channel)||'Test', items, totals:developerTotals(row.total)};
}

export async function receive(token, request=fetch, now=Date.now(), creator="Developer Tools") {
  const url = new URL(endpoint), tickets = new Map();
  url.searchParams.set('after',new Date(now-86400000).toISOString());
  url.searchParams.set('created_by',creator);
  for(let page=0;page<20;page++) {
    const res=await request(url.href,{headers:{'X-Access-Token':token},
      redirect:'manual',signal:AbortSignal.timeout(8000)});
    if(!res.ok) throw Error('Order read failed');
    const rows=await res.json();
    if(!Array.isArray(rows)) throw Error('Invalid order list');
    for(const row of rows){
      const ticket=project(row,creator);
      if(ticket) tickets.set(ticket.id,ticket);
    }
    const cursor=res.headers.get('x-cursor-next');
    if(!cursor) return [...tickets.values()].sort((a,b)=>a.created.localeCompare(b.created));
    url.searchParams.set('cursor',cursor);
  }
  throw Error('Incomplete result');
}
