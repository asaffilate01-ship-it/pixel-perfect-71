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
