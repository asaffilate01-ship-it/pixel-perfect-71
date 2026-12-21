// Owner connection health. Reports which settings are present, never a value.
import {approvals,marketSettings} from './market.mjs';
import {grantSettings} from './production-grant.mjs';
const has=(env,name)=>!!env[name]?.trim();
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function configurationHealth(env) {
  const flags=approvals(env), gaps=[], warnings=[], notes=[];
  const need=(name,label,ok,why)=>{if(!ok)gaps.push({name,label,why})};
  const site=env.HUBRISE_LUTON_PRODUCTION_LOCATION;
  need('HUBRISE_LUTON_PRODUCTION_LOCATION','Marketplace location',site==='175yq-0',site?'Does not match the approved Luton kitchen.':'Not set.');
  need('HUBRISE_PRODUCTION_CLIENT_ID','Connection ID',has(env,'HUBRISE_PRODUCTION_CLIENT_ID'),'The live connection ID is not set.');
  need('HUBRISE_PRODUCTION_CLIENT_SECRET','Connection secret',has(env,'HUBRISE_PRODUCTION_CLIENT_SECRET'),'The live connection secret is not set.');
  const reused=(has(env,'HUBRISE_PRODUCTION_CLIENT_ID')&&env.HUBRISE_PRODUCTION_CLIENT_ID.trim()===env.HUBRISE_DEV_CLIENT_ID?.trim())||
    (has(env,'HUBRISE_PRODUCTION_CLIENT_SECRET')&&env.HUBRISE_PRODUCTION_CLIENT_SECRET.trim()===env.HUBRISE_DEV_CLIENT_SECRET?.trim());
  if(reused)gaps.push({name:'HUBRISE_PRODUCTION_CLIENT_ID',label:'Connection ID',why:'Live credentials match the developer client used for test orders. They must be different.'});
  const managed=env.MEALDECK_HUBRISE_MANAGED_CONNECTION==='enabled';
  need('MEALDECK_HUBRISE_MANAGED_CONNECTION','Owner-managed connection',managed,'Managed owner connection is not switched on.');
  if(has(env,'HUBRISE_LUTON_PRODUCTION_TOKEN'))
    gaps.push({name:'HUBRISE_LUTON_PRODUCTION_TOKEN',label:'Old fixed access token',why:'A legacy fixed token is set. It blocks the managed owner connection and must be removed.'});
  need('MEALDECK_HUBRISE_PRODUCTION_ADMIN_ID','Designated owner account',uuid.test(env.MEALDECK_HUBRISE_PRODUCTION_ADMIN_ID?.trim()??''),
    'The designated owner account is not set, so nobody can approve the connection.');
  need('MEALDECK_LUTON_MARKETPLACE_APPROVAL','Luton read-only approval',flags.approval,'Read-only marketplace approval for Luton is not recorded.');
  const sources=[['UBER_EATS','Uber Eats'],['JUST_EAT','Just Eat'],['DELIVEROO','Deliveroo']].map(([key,name])=>({name,
    client:has(env,'MEALDECK_'+key+'_BRIDGE_CLIENT'),courier:has(env,'MEALDECK_'+key+'_COURIER_REF'),
    collection:key==='UBER_EATS'&&has(env,'MEALDECK_UBER_EATS_COLLECTION_REF')}));
  const uber=sources[0];
  need('MEALDECK_UBER_EATS_BRIDGE_CLIENT','Uber Eats source name',uber.client,'The exact source name of the Uber Eats connection is not set.');
  // Optional: verified Luton delivery orders carry no service ref, and no collection order has been observed yet.
  if(!uber.courier)notes.push('Uber Eats deliveries are matched without a service reference. Who delivers is shown as not confirmed.');
  if(!uber.collection)notes.push('Uber Eats collections are matched without a service reference, as customer collection with no courier.');
  if(uber.collection&&uber.courier&&env.MEALDECK_UBER_EATS_COLLECTION_REF===env.MEALDECK_UBER_EATS_COURIER_REF)
    gaps.push({name:'MEALDECK_UBER_EATS_COLLECTION_REF',label:'Uber Eats collection reference',why:'Collection and courier references are identical. They must differ.'});
  if(flags.writes)warnings.push('Status updates to platforms are switched on. They must stay off during read-only commissioning.');
  if(flags.autoAccept)warnings.push('Just Eat automatic acceptance is switched on. It must stay off.');
  if(flags.deliverooWrites)warnings.push('Deliveroo writes are switched on. They must stay off.');
  for(const other of sources.slice(1))
    if(other.client||other.courier)warnings.push(other.name+' is configured. Only Uber Eats is approved for Luton at present.');
  const reading=managed?!!grantSettings(env)&&!!marketSettings({...env,HUBRISE_LUTON_PRODUCTION_TOKEN:'presence-check'}):!!marketSettings(env);
  return {managed,reading,gaps,warnings,notes,sources,writes:flags.writes,autoAccept:flags.autoAccept,scope:'orders read only'};
}

// Counts only. No order content leaves the queue through this summary.
export function queueHealth(tickets,now=Date.now()) {
  const closed=new Set(['cancelled','rejected','completed','delivery_failed']);
  const summary={active:0,unmatched:0,historical:0,conflicts:0,recovered:0,lastSeen:'',lastVia:''};
  for(const t of Array.isArray(tickets)?tickets:[]){
    if(t.diagnostic)summary.unmatched++;
    else if(t.historical)summary.historical++;
    else if(!closed.has(t.status))summary.active++;
    if(t.conflict)summary.conflicts++;
    if(t.recovered)summary.recovered++;
    if(typeof t.seen==='string'&&Date.parse(t.seen)<=now&&t.seen>summary.lastSeen){summary.lastSeen=t.seen;summary.lastVia=t.via==='recovery'?'recovery':'callback'}
  }
  return summary;
}
