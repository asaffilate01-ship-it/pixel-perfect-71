// Pure kitchen-screen rules for platform orders, shared by the screen and its tests.
const closed=new Set(['cancelled','rejected','completed','delivery_failed']);

// One alert per new open order or unmatched order. Older recovered orders and
// closed orders never sound.
export function alertIds(tickets) {
  return tickets.filter(t=>!t.historical&&!closed.has(t.status)).map(t=>(t.diagnostic?'unmatched:':'')+t.id);
}

// Printing is always a deliberate staff action. Nothing prints automatically.
export function printDecision(ticket,printed) {
  if(ticket.diagnostic)return {allowed:false,reason:'Printing blocked. This order is not matched. Use the platform tablet.'};
  if(ticket.pending||ticket.conflict||['cancelled','rejected','delivery_failed'].includes(ticket.status))
    return {allowed:false,reason:'Printing blocked. Check the original order.'};
  if(ticket.historical)return {allowed:false,reason:'Printing blocked for an older recovered order. Check the platform tablet.'};
  return {allowed:true,copy:printed.has(ticket.id)};
}

// Raised whenever the kitchen screen and the server must change together. A
// screen older than the server asks staff to reload; it never reloads itself.
export const SCREEN_VERSION=2;

// One status read, classified. Only a definite server answer changes what the
// kitchen is told: a timeout, a network drop or a 5xx is "temporary" and keeps
// the last known orders on screen, marked as not updated.
export function readOutcome(status,body) {
  if(status===401||status===403)return 'access';
  if(status===200&&body&&typeof body==='object'){
    if(body.configured===false)return body.reason==='not_connected'?'not_connected':'setup_pending';
    if(Array.isArray(body.orders))return 'ready';
  }
  return 'temporary';
}

// Milliseconds until the next automatic read. Temporary failures retry quickly
// and then back off; an unfinished setup is still re-checked twice a minute.
export function retryDelay(state,failures=0) {
  if(state==='temporary')return [5000,15000,30000][Math.max(0,failures-1)]??60000;
  if(state==='setup_pending')return 30000;
  if(state==='access')return 60000;
  return 15000;
}

// Per-source counts and times taken only from orders actually stored. Nothing
// here claims an order arrived unless one is in the list.
export function sourceSummary(tickets,name) {
  const summary={active:0,unmatched:0,lastOrder:'',lastNotification:''};
  for(const t of Array.isArray(tickets)?tickets:[]){
    if(t.channel!==name)continue;
    if(t.diagnostic)summary.unmatched++;
    else if(!t.historical&&!closed.has(t.status))summary.active++;
    if(typeof t.created==='string'&&t.created>summary.lastOrder)summary.lastOrder=t.created;
    if(t.via==='callback'&&typeof t.seen==='string'&&t.seen>summary.lastNotification)summary.lastNotification=t.seen;
  }
  return summary;
}

// Compact status for one source. `tone` is ok, wait or alert. `at` formats a time.
// `known` is false until one read has succeeded: counts are then not stated at all.
export function sourceStatus({state,link,summary,known=true,at=String}) {
  const rows=[];
  const add=(label,value,tone='ok')=>rows.push({label,value,tone});
  if(state==='setup_pending'){add('Connection','Setup pending','wait');return rows}
  if(state==='not_connected'){add('Connection','Not connected','alert');return rows}
  if(state==='checking'){add('Connection','Checking…','wait');return rows}
  const pendingText=state==='ready'?'Checking…':'Could not be checked';
  const connection=link?.connection;
  if(connection==='verified')add('Connection','Verified'+(link.at?' '+at(link.at):''));
  else if(connection==='mismatch')add('Connection','Wrong account. Tell the owner','alert');
  else if(connection==='unknown')add('Connection','Could not be checked','wait');
  else add('Connection',pendingText,'wait');
  const notifications=link?.notifications;
  if(notifications==='registered')add('Order notifications','On');
  else if(notifications==='absent')add('Order notifications','Not switched on. Tell the owner','alert');
  else if(notifications==='conflict')add('Order notifications','Set up differently. Tell the owner','alert');
  else add('Order notifications',connection?'Could not be checked':pendingText,'wait');
  if(!known){add('Orders','Not known yet','wait');return rows}
  // Wording is about tickets on this screen only, never about the merchant's sales:
  // orders already completed elsewhere are deliberately not imported.
  add('Last KDS ticket',summary.lastOrder?at(summary.lastOrder):'None received here in the last 24 hours');
  add('Now',summary.active?summary.active+' active':'No active marketplace tickets');
  if(summary.unmatched)add('Not matched',String(summary.unmatched),'alert');
  return rows;
}
