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
