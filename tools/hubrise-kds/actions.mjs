export const actions = {
  new: ['accepted','rejected'],
  received: ['accepted','rejected'],
  accepted: ['in_preparation','cancelled'],
  in_preparation: ['awaiting_collection','cancelled'],
  awaiting_collection: ['in_delivery','cancelled'],
  in_delivery: ['completed','delivery_failed'],
};
export const label = {
  new:'New',received:'Received',accepted:'Accepted',rejected:'Rejected',
  in_preparation:'Preparing',awaiting_collection:'Ready for collection',
  in_delivery:'In delivery',completed:'Completed',cancelled:'Cancelled',
  delivery_failed:'Delivery failed',
};

// Only synthetic website deliveries have a fixed courier. Never infer
// marketplace delivery responsibility from a channel name on a received order.
export function simulationDriver(channel) {
  return {Website:'Uber Direct','Just Eat':'Just Eat courier','Uber Eats':'Uber Eats courier'}[channel];
}

const terminal = new Set(['cancelled','rejected','completed','delivery_failed']);
export function allowed(ticket) {
  if (ticket.conflict || !Object.hasOwn(actions,ticket.status)) return [];
  return actions[ticket.status].filter(step =>
    !(ticket.courierManaged && ['in_delivery','completed','delivery_failed'].includes(step)));
}

// Preserve repeated transitions (A → B → A) but omit identical polling snapshots.
// Show the reported status during a conflict, never silently reopen a ticket.
export function observe(memory, ticket, record) {
  const prior=memory.get(ticket.id);
  const closed=prior?.closed || (terminal.has(ticket.status) ? ticket.status : '');
  const conflict=!!closed && closed!==ticket.status;
  if(prior?.status!==ticket.status) {
    record('received',{id:ticket.id,status:ticket.status});
    if(conflict) record('terminal conflict',{id:ticket.id,status:ticket.status});
  }
  if(ticket.deliveryStatus && ticket.deliveryStatus!==prior?.deliveryStatus)
    record('courier',{id:ticket.id,status:ticket.deliveryStatus});
  memory.set(ticket.id,{status:ticket.status,closed,deliveryStatus:ticket.deliveryStatus ?? prior?.deliveryStatus});
  return {...ticket,conflict};
}
